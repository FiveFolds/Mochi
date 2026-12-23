"""Private IPC DM adapter for the pinned self-account, not a bot client."""
import asyncio
import json
import os
import stat
import sys
import time
import io
import base64
import re
from types import SimpleNamespace

class TextDM:
    def __init__(self, client, discord, owners, self_id):
        self.client, self.discord, self.owners, self.self_id = client, discord, owners, self_id
        self.reader = self.writer = self.task = None
        self.channels, self.accepted = {}, {}
        # request id -> monotonic expiry. Completed or abandoned commands are pruned here, so outbound commands
        # never permanently lock out after 4,096 unique requests (Nov: a never-pruned set blocked sends forever).
        self.requests = {}
        # Her own messages still open to a reaction (an approval request she asked the owner to answer with one).
        self.own_sent = {}
        self.lock = asyncio.Lock()
        self.uploads = {}
        # Group DMs and server channels the owner joined her to, pushed by core. Nothing else outside owner DMs is forwarded.
        self.groups, self.group_channels = set(), {}
        self.enabled = os.environ.get("DISCORD_SELF_DM_ENABLED") == "true"

    async def write(self, obj):
        if not self.writer or self.writer.is_closing():
            raise ValueError("Text IPC unavailable")
        raw = (json.dumps(obj, ensure_ascii=True) + "\n").encode()
        if len(raw) > 49152:
            raise ValueError("Text IPC budget")
        async with self.lock:
            if self.writer.transport.get_write_buffer_size() > 65536:
                raise ValueError("Text IPC backpressure")
            self.writer.write(raw)
            await asyncio.wait_for(self.writer.drain(), 3)

    async def ready(self):
        if not self.enabled:
            return
        if not self.client.user or str(self.client.user.id) != self.self_id:
            raise ValueError("Self identity mismatch")
        # Reconnect when the previous connection died. Core restarts on every deploy, and the old writer stays
        # non-None while the socket is gone, so the old guard never reconnected: message() then dropped every
        # inbound DM silently and she looked offline while the container was healthy (Nov 24, ~2h).
        live = bool(self.writer) and not self.writer.is_closing() and not getattr(self.writer, "_kamakura_dead", False)
        print("text-ipc-ready", "keep" if live else "reconnect", file=sys.stderr, flush=True)
        if live:
            pass
        else:
            # Stop the old reader loop first: its finally closes the writer it was handed, and if that is the
            # live object it kills the connection we are about to make (Nov 24: reconnect flapped every minute).
            if self.task:
                self.task.cancel()
                try:
                    await self.task
                except BaseException:
                    pass
                self.task = None
            self.writer = self.reader = None
            path, token = os.environ["DISCORD_TEXT_IPC_PATH"], os.environ["DISCORD_TEXT_IPC_TOKEN"]
            for name, mode in ((os.path.dirname(path), 0o700), (path, 0o600)):
                st = os.lstat(name)
                valid = stat.S_ISDIR(st.st_mode) if mode == 0o700 else stat.S_ISSOCK(st.st_mode)
                if not valid or st.st_uid != os.getuid() or stat.S_IMODE(st.st_mode) != mode:
                    raise ValueError("Unsafe text IPC")
            if not os.path.isabs(path) or len(token) != 64:
                raise ValueError("Invalid text IPC")
            self.reader, self.writer = await asyncio.open_unix_connection(path, limit=49152)
            await self.write({"type": "hello", "self": self.self_id, "token": token})
            hello = json.loads(await asyncio.wait_for(self.reader.readline(), 3))
            if hello.get("type") != "hello":
                raise ValueError("Text IPC handshake")
            self.task = asyncio.create_task(self.commands())
        await self.write({"type": "ready", "self": self.self_id})
        await self.restore_destinations()

    async def restore_destinations(self):
        """Owner DM channels from the login payload, so results and reminders reach owners after a restart."""
        for channel in list(getattr(self.client, "private_channels", None) or []):
            account = str(getattr(getattr(channel, "recipient", None), "id", ""))
            if account not in self.owners or not self.valid(channel, account):
                continue
            previous = self.channels.get(account)
            if previous is not None and str(previous.id) != str(channel.id):
                continue
            self.channels[account] = channel
            await self.write({"type": "destination", "self": self.self_id, "account": account,
                              "owner": self.owners[account], "channel": str(channel.id)})

    def valid(self, channel, account):
        return (isinstance(channel, self.discord.DMChannel)
                and str(getattr(getattr(channel, "recipient", None), "id", "")) == account
                and self.owners.get(account) is not None
                and self.client.user and str(self.client.user.id) == self.self_id)

    @staticmethod
    def embed_media(m):
        """A GIF from the picker or a linked image is an embed, not an attachment: its still preview, from Discord's own
        media proxy, so she sees what was sent."""
        out = []
        for e in (getattr(m, "embeds", None) or [])[:2]:
            if getattr(e, "type", None) not in ("gifv", "image"):
                continue
            for part in (getattr(e, "thumbnail", None), getattr(e, "image", None)):
                url = getattr(part, "proxy_url", None) if part is not None else None
                if isinstance(url, str) and url.startswith("https://media.discordapp.net/external/") and len(url) < 2000:
                    out.append({"url": url, "mime": "image/png", "size": 0, "filename": "gif-preview"})
                    break
        return out[:max(0, 4 - len(m.attachments))]

    def group_channel(self, channel):
        d = self.discord
        kinds = tuple(k for k in (getattr(d, "GroupChannel", None), getattr(d, "TextChannel", None), getattr(d, "Thread", None)) if k)
        return bool(kinds) and isinstance(channel, kinds)

    def allowed_mentions(self, channel, text, group):
        none = self.discord.AllowedMentions.none()
        if not group:
            return none
        ids = []
        for match in re.finditer(r"<@!?([1-9][0-9]{16,19})>", text):
            if match.group(1) not in ids:
                ids.append(match.group(1))
        if not ids:
            return none
        known = set()
        for user in getattr(channel, "recipients", None) or []:
            uid = str(getattr(user, "id", "") or "")
            if uid:
                known.add(uid)
        guild = getattr(channel, "guild", None)
        for member in getattr(guild, "members", None) or []:
            uid = str(getattr(member, "id", "") or "")
            if uid:
                known.add(uid)
        if known:
            ids = [i for i in ids if i in known]
        if not ids:
            return none
        return self.discord.AllowedMentions(everyone=False, roles=False, users=[SimpleNamespace(id=int(i)) for i in ids], replied_user=False)

    def group_title(self, channel):
        clean = lambda s: re.sub(r"[\x00-\x1f\[\]]", "", str(s or "")).strip()
        name = clean(getattr(channel, "name", None))
        if not name:
            recipients = [u for u in (getattr(channel, "recipients", None) or []) if str(getattr(u, "id", "")) != self.self_id]
            name = ", ".join(clean(getattr(u, "display_name", None) or getattr(u, "name", "")) for u in recipients[:4])
        return name[:60]

    def group_members(self, channel):
        """Known members of a joined group for ping resolution; never exposes the bot itself."""
        out, seen = [], set()
        users = list(getattr(channel, "recipients", None) or [])
        guild = getattr(channel, "guild", None)
        if not users and guild is not None:
            users = list(getattr(guild, "members", None) or [])
        for user in users:
            uid = str(getattr(user, "id", "") or "")
            if not re.fullmatch(r"[1-9][0-9]{16,19}", uid) or uid == self.self_id or uid in seen:
                continue
            seen.add(uid)
            raw = getattr(user, "display_name", None) or getattr(user, "name", None) or ""
            name = re.sub(r"[\x00-\x1f\[\]]", "", str(raw)).strip()[:60] or uid
            out.append({"id": uid, "name": name})
        return out[:100]

    async def group_message(self, m):
        cid, account, text = str(m.channel.id), str(m.author.id), m.content or ""
        joined = cid in self.groups
        command = text.strip().lower() in ("/join", "/leave")
        if (account == self.self_id or m.author.bot or getattr(m, "webhook_id", None) or m.is_system()
                or len(text) > 8000 or not (joined or (command and account in self.owners))):
            return
        at = int(m.created_at.timestamp() * 1000)
        # Too old is a replay; "from the future" only means this machine's clock is behind (the VM after the Mac slept).
        if time.time() * 1000 - at > 120000 or at - time.time() * 1000 > 6 * 3600 * 1000:
            return
        mid = str(m.id)
        now = time.monotonic()
        self.accepted = {k: expiry for k, expiry in self.accepted.items() if expiry > now}
        if (cid, mid) in self.accepted or len(self.accepted) >= 4096:
            return
        self.accepted[(cid, mid)] = now + 300
        self.group_channels[cid] = m.channel
        ref = getattr(m.reference, "resolved", None) if m.reference is not None else None
        ref_author = str(getattr(getattr(ref, "author", None), "id", ""))
        ref_name = re.sub(r"[\x00-\x1f\[\]]", "", str(getattr(getattr(ref, "author", None), "display_name", None) or getattr(getattr(ref, "author", None), "name", "") or "")).strip()[:40]
        mentions = [str(getattr(u, "id", "")) for u in (m.mentions or [])]
        name = re.sub(r"[\x00-\x1f\[\]]", "", str(getattr(m.author, "display_name", None) or getattr(m.author, "name", "") or "")).strip()[:40]
        attachments = [{"url": a.url, "mime": a.content_type or "", "size": a.size,
                        "filename": str(getattr(a, "filename", "") or "attachment")[:255]}
                       for a in m.attachments[:4]] + self.embed_media(m) if joined else []
        title = self.group_title(m.channel)
        await self.write({"type": "group_message", "self": self.self_id, "channel": cid, "id": mid, "title": title,
                          "author": account, "owner": self.owners.get(account), "name": name or "someone",
                          "text": text, "at": at,
                          "mentioned": self.self_id in mentions,
                          "mentionsOthers": any(u != self.self_id for u in mentions),
                          "repliedToId": ref_author, "repliedToName": ref_name,
                          "reference": m.reference is not None, "repliedToSelf": ref_author == self.self_id,
                          "referenceId": str(getattr(m.reference, "message_id", "") or "") if m.reference is not None else "",
                          "quoted": (getattr(ref, "content", "") or "")[:2000] if ref is not None else "",
                          "embeds": bool(m.embeds), "snapshots": bool(getattr(m, "message_snapshots", None)),
                          "attachments": attachments})

    async def message(self, m):
        if not self.enabled or not self.writer:
            return
        if self.group_channel(m.channel):
            return await self.group_message(m)
        account, channel, mid = str(m.author.id), m.channel, str(m.id)
        if (account == self.self_id or not self.valid(channel, account)
            or getattr(m, "guild", None) is not None or m.author.bot
            or getattr(m, "webhook_id", None) or m.is_system()
            or len(m.content) > 8000):
            return
        at = int(m.created_at.timestamp() * 1000)
        # Too old is a replay; "from the future" only means this machine's clock is behind (the VM after the Mac slept).
        if time.time() * 1000 - at > 120000 or at - time.time() * 1000 > 6 * 3600 * 1000:
            return
        cid = str(channel.id)
        previous = self.channels.get(account)
        if previous is not None and str(previous.id) != cid:
            return
        now = time.monotonic()
        self.accepted = {k: expiry for k, expiry in self.accepted.items() if expiry > now}
        if (cid, mid) in self.accepted or len(self.accepted) >= 4096:
            return
        self.channels[account] = channel
        self.accepted[(cid, mid)] = now + 300
        attachments = [{"url": a.url, "mime": a.content_type or "", "size": a.size,
                        "filename": str(getattr(a, "filename", "") or "attachment")[:255]}
                       for a in m.attachments[:4]] + self.embed_media(m)
        await self.write({"type": "message", "self": self.self_id, "account": account,
                          "owner": self.owners[account], "channel": cid, "id": mid,
                          "text": m.content, "at": at, "recipient": account,
                          "dm": True, "guild": False, "group": False,
                          "bot": False, "webhook": False, "system": False,
                          "reference": m.reference is not None, "embeds": bool(m.embeds),
                          "snapshots": bool(getattr(m, "message_snapshots", [None])),
                          "attachments": attachments})

    async def command(self, m):
        request = m.get("request")
        if not isinstance(request, str) or len(request) != 32 or any(c not in "0123456789abcdef" for c in request):
            raise ValueError("Invalid request")
        now = time.monotonic()
        # Prune completed/expired claims first: a claim only has to outlive the command's execution and any retry
        # window. Without this, 4,096 unique requests permanently locked out every outbound command.
        self.requests = {k: v for k, v in self.requests.items() if v > now}
        # A stale, abandoned upload must not block a fresh one beyond its own 120s window.
        self.uploads = {k: v for k, v in self.uploads.items() if v["expires"] > now}
        if request in self.requests or len(self.requests) >= 4096:
            raise ValueError("Duplicate request")
        self.requests[request] = now + 120  # Claim before side effect, never retry ambiguous delivery.
        account, cid = m.get("account"), m.get("channel")
        if m.get("group") is True:
            # A joined group: only a channel she saw a message in, still joined, and still a group or server channel.
            channel = self.group_channels.get(cid)
            if channel is None and cid in self.groups and isinstance(cid, str) and cid.isdigit():
                channel = self.client.get_channel(int(cid))  # after a restart, before anyone spoke there
            if (m.get("self") != self.self_id or cid not in self.groups or not channel
                    or not self.group_channel(channel) or str(channel.id) != cid):
                raise ValueError("Destination denied")
            account = owner = None
        else:
            channel = self.channels.get(account)
            if (m.get("self") != self.self_id or not channel or not self.valid(channel, account)
                or self.owners.get(account) != m.get("owner") or str(channel.id) != cid):
                raise ValueError("Destination denied")
            owner = m["owner"]
        if m.get("type") == "send":
            text = m.get("text")
            if not isinstance(text, str) or not text or len(text) > 2000:
                raise ValueError("Text budget")
            reply = m.get("replyTo")
            if reply and self.accepted.get((cid, reply), 0) <= time.monotonic():
                raise ValueError("Reply denied")
            # A MessageReference works in every channel kind; GroupChannel has no get_partial_message in this library, so
            # every reply in a group DM failed before it was sent (Nov 13). A deleted target sends as a plain message.
            m["_sent"] = True
            reference = self.discord.MessageReference(message_id=int(reply), channel_id=int(cid), fail_if_not_exists=False) if reply else None
            sent = await channel.send(text, allowed_mentions=self.allowed_mentions(channel, text, m.get("group") is True),
                                      **({"reference": reference, "mention_author": False} if reference else {}))
            # Core reacts to this same message to offer the owner a thumbs-up/thumbs-down answer.
            sent_id = str(getattr(sent, "id", "") or "")
            if sent_id:
                m["_sent_id"] = sent_id
                self.own_sent[(cid, sent_id)] = time.monotonic() + 900
        elif m.get("type") in ("file_begin", "file_chunk", "file_finish"):
            now = time.monotonic()
            self.uploads = {k:v for k,v in self.uploads.items() if v["expires"] > now}
            uid = m.get("upload")
            if not isinstance(uid,str) or not re.fullmatch("[a-f0-9]{32}",uid):
                raise ValueError("Upload identity")
            if m["type"] == "file_begin":
                size, filename = m.get("size"), m.get("filename")
                if self.uploads or not isinstance(size,int) or not 0 < size <= 8*1024*1024 or not isinstance(filename,str) or not re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9_.-]{0,239}",filename):
                    raise ValueError("Upload budget")
                self.uploads[uid] = {"account":account,"channel":cid,"owner":owner,"size":size,"filename":filename,"data":bytearray(),"expires":now+120}
            else:
                entry = self.uploads.get(uid)
                if not entry or (entry["account"],entry["channel"],entry["owner"]) != (account,cid,owner):
                    raise ValueError("Upload scope")
                if m["type"] == "file_chunk":
                    raw = m.get("data")
                    if not isinstance(raw,str) or len(raw)>32768 or m.get("offset")!=len(entry["data"]):
                        raise ValueError("Chunk scope")
                    chunk = base64.b64decode(raw,validate=True)
                    if not chunk or len(chunk)>24576 or len(entry["data"])+len(chunk)>entry["size"]:
                        raise ValueError("Chunk budget")
                    entry["data"].extend(chunk)
                else:
                    self.uploads.pop(uid)  # consume before upload; ambiguous errors never retry
                    if len(entry["data"])!=entry["size"]:
                        raise ValueError("Incomplete upload")
                    f = self.discord.File(io.BytesIO(entry["data"]),filename=entry["filename"])
                    m["_sent"] = True
                    try:
                        sent = await channel.send(file=f,allowed_mentions=self.discord.AllowedMentions.none())
                        if not sent or not getattr(sent,"id",None) or len(getattr(sent,"attachments",[]))!=1 or str(sent.channel.id)!=cid:
                            raise ValueError("Upload unconfirmed")
                    finally:
                        f.close()
        elif m.get("type") == "react":
            mid, emoji = m.get("id"), m.get("emoji")
            now = time.monotonic()
            self.own_sent = {k: v for k, v in self.own_sent.items() if v > now}
            # Her own recent message is a valid target: that is how an approval request offers its thumbs.
            if (self.accepted.get((cid, mid), 0) <= now and self.own_sent.get((cid, mid), 0) <= now) or not isinstance(emoji, str) or not emoji or len(emoji) > 16:
                raise ValueError("Reaction denied")
            get = getattr(channel, "get_partial_message", None)
            # Group DMs cannot build a partial message here: fetch the real one (it is a recent, accepted message).
            target = get(int(mid)) if get else await channel.fetch_message(int(mid))
            m["_sent"] = True
            await target.add_reaction(emoji)
        elif m.get("type") == "unsend":
            # Her own recent messages in this chat only: found by author in the channel itself, so it survives a restart.
            count, contains = m.get("count"), m.get("contains")
            if not isinstance(count, int) or not 1 <= count <= 10 or (contains is not None and (not isinstance(contains, str) or len(contains) > 200)):
                raise ValueError("Unsend budget")
            needle = contains.strip().lower() if contains else None
            removed = 0
            async for message in channel.history(limit=60):
                if removed >= count:
                    break
                if str(getattr(message.author, "id", "")) != str(self.self_id):
                    continue
                if needle and needle not in (message.content or "").lower():
                    continue
                m["_sent"] = True
                await message.delete()
                removed += 1
            if not removed:
                raise ValueError("Nothing to unsend")
        elif m.get("type") == "typing":
            trigger = getattr(channel, "trigger_typing", None)
            if callable(trigger):
                await trigger()
            else:
                async with channel.typing():
                    pass
        else:
            raise ValueError("Command denied")

    async def commands(self):
        # Bind the objects this loop owns: a later ready() replaces self.writer, and closing self.writer from
        # here would tear down the new connection instead of this one.
        reader, writer = self.reader, self.writer
        print("text-ipc-loop-start", file=sys.stderr, flush=True)
        try:
            while True:
                raw = await reader.readline()
                if not raw:
                    break
                m = json.loads(raw)
                if m.get("type") == "groups":
                    channels = m.get("channels")
                    if m.get("self") == self.self_id and isinstance(channels, list) and len(channels) <= 256 and all(isinstance(c, str) and re.fullmatch("[0-9]{17,20}", c) for c in channels):
                        self.groups = set(channels)
                        self.group_channels = {k: v for k, v in self.group_channels.items() if k in self.groups}
                        titles, members = {}, {}
                        for cid in channels:
                            channel = self.group_channels.get(cid)
                            if channel is None:
                                channel = self.client.get_channel(int(cid))
                            if channel is None:
                                channel = next((c for c in (getattr(self.client, "private_channels", None) or []) if str(getattr(c, "id", "")) == cid), None)
                            if channel is not None and self.group_channel(channel):
                                name = self.group_title(channel)
                                if name:
                                    titles[cid] = name
                                roster = self.group_members(channel)
                                if roster:
                                    members[cid] = roster
                        await self.write({"type": "group_titles", "self": self.self_id, "titles": titles, "members": members})
                    continue
                reason = None
                try:
                    # A file upload waits on Discord's network; 12s timed out multi-MB videos and made them look unconfirmed.
                    await asyncio.wait_for(self.command(m), 120 if m.get("type") == "file_finish" else 12)
                    ok, refused = True, False
                except Exception as error:
                    # Certain that nothing was posted: it failed before any network call, or Discord answered with a
                    # client error. A timeout or connection error after sending started stays unconfirmed.
                    http = getattr(self.discord, "HTTPException", None)
                    ok = False
                    refused = not m.get("_sent") or bool(http and isinstance(error, http) and getattr(error, "status", 500) < 500)
                    # Only our own fixed validation strings, and only when no network call happened: never HTTP detail.
                    reason = str(error)[:60] if not m.get("_sent") else None
                await self.write({"type": "result", "request": m.get("request"), "ok": ok, **({"refused": True} if refused else {}), **({"reason": reason} if reason else {}), **({"id": m["_sent_id"]} if m.get("_sent_id") else {})})
        except Exception as error:
            # Type name only: never message text, tokens, paths or signed URLs.
            print("text-ipc-loop-error", type(error).__name__, file=sys.stderr, flush=True)
        finally:
            self.uploads.clear()
            print("text-ipc-loop-exit", file=sys.stderr, flush=True)
            # Mark the connection this loop owned as dead so ready() reconnects; never touch a newer one.
            try:
                writer._kamakura_dead = True
            except Exception:
                pass
            writer.close()

    async def close(self):
        print("text-ipc-close", file=sys.stderr, flush=True)
        if self.task:
            self.task.cancel()
            await asyncio.gather(self.task, return_exceptions=True)
        if self.writer:
            self.writer.close()

    async def reaction(self, payload):
        """The owner's reaction in an owner DM, forwarded so core can answer an approval request with a thumb."""
        if not self.enabled:
            return
        account = str(getattr(payload, "user_id", "") or "")
        mid = str(getattr(payload, "message_id", "") or "")
        cid = str(getattr(payload, "channel_id", "") or "")
        emoji = getattr(payload, "emoji", None)
        name = str(getattr(emoji, "name", "") or "")
        if not account or account == self.self_id or account not in self.owners or not mid.isdigit() or not cid.isdigit():
            return
        channel = self.channels.get(account)
        if not channel or str(getattr(channel, "id", "")) != cid:
            return
        if not name or len(name) > 32:
            return
        now = time.monotonic()
        self.own_sent = {k: v for k, v in self.own_sent.items() if v > now}
        # Only a message core already tracks (the owner's, or one of hers) means anything to an open request.
        if self.accepted.get((cid, mid), 0) <= now and self.own_sent.get((cid, mid), 0) <= now:
            return
        await self.write({"type": "reaction", "self": self.self_id, "account": account,
                          "owner": self.owners[account], "channel": cid, "id": mid,
                          "message_id": mid, "emoji": name})