"""Offline-testable bounded audio and authorization primitives."""
import base64
import binascii
import json
import math
import queue
import re
import threading
import time
from latency import duration

FRAME = 960
LINE = 8192

def snowflake(value):
    return isinstance(value, str) and bool(re.fullmatch(r"[1-9][0-9]{16,19}", value)) and int(value) <= 18446744073709551615

def authorize(env):
    owners = json.loads(env.get("DISCORD_VOICE_OWNER_IDS", "{}"))
    allowed = set(filter(None, env.get("DISCORD_VOICE_ALLOWED_USERS", "").split(",")))
    canonical = set(env.get("SANDBOX_ALLOWED_USERS", "").split(","))
    self_id = env.get("DISCORD_VOICE_SELF_ID", "")
    if not snowflake(self_id) or not allowed or "*" in canonical or not isinstance(owners, dict) or set(owners) != allowed:
        raise ValueError("Invalid owner authorization")
    for user, owner in owners.items():
        if not snowflake(user) or user == self_id or not isinstance(owner, str) or not (re.fullmatch(r"[1-9][0-9]{0,19}", owner) or owner == "discord-" + user) or owner not in canonical:
            raise ValueError("Invalid owner mapping")
    return owners, self_id

def authorize_guests(env, owners, self_id):
    """Named people the owner lets call her for voice only: never an owner, never herself."""
    guests = set(filter(None, (g.strip() for g in env.get("DISCORD_VOICE_GUEST_IDS", "").split(","))))
    if any(not snowflake(g) or g == self_id or g in owners for g in guests):
        raise ValueError("Invalid guest list")
    return guests

def read_guest_file(path, owners, self_id):
    """Runtime guest additions written by core: unknown/bad entries are ignored, never an owner or herself."""
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
        ids = data.get("guests") if isinstance(data, dict) else data
        if not isinstance(ids, list):
            return set()
        return {g for g in ids if isinstance(g, str) and snowflake(g) and g != self_id and g not in owners}
    except Exception:
        return set()

def authorize_group_callers(env, owners, self_id):
    """Non-owner Discord users whose presence lets her join a group call (e.g. Makeify)."""
    callers = set(filter(None, (g.strip() for g in env.get("DISCORD_VOICE_GROUP_CALLERS", "").split(","))))
    if any(not snowflake(g) or g == self_id or g in owners for g in callers):
        raise ValueError("Invalid group caller list")
    return callers

def call_owner(user, owners, guests):
    """The identity a call runs under: the owner's mapping, a guest's own id that no owner check accepts, or None."""
    if user in owners:
        return owners[user]
    return "discord-guest:" + user if user in guests else None

def group_call_authorized(present_ids, owners, group_callers):
    """A group call is allowed when the owner or a configured group caller is in the voice channel."""
    present = {str(uid) for uid in present_ids}
    return bool(present & (set(owners) | set(group_callers)))

def mix_pcm_frames(chunks):
    """Mix same-length 20 ms PCM frames from several speakers into one, clipping to int16."""
    if not chunks:
        return bytes(FRAME)
    if len(chunks) == 1:
        return chunks[0]
    import array
    mixed = [0] * (FRAME // 2)
    for chunk in chunks:
        samples = array.array("h")
        samples.frombytes(chunk)
        for index, value in enumerate(samples):
            total = mixed[index] + value
            mixed[index] = 32767 if total > 32767 else (-32768 if total < -32768 else total)
    return array.array("h", mixed).tobytes()

def decode_pcm(value):
    if not isinstance(value, str) or len(value) != 1280:
        raise ValueError("Invalid frame")
    try:
        data = base64.b64decode(value, validate=True)
    except (ValueError, binascii.Error) as exc:
        raise ValueError("Invalid frame") from exc
    if len(data) != FRAME or base64.b64encode(data).decode() != value:
        raise ValueError("Invalid frame")
    return data

class AudioGate:
    """Thread-safe, fixed-size playback queue. Closing is irreversible."""
    def __init__(self, counts=None):
        self.counts = counts if counts is not None else {}
        self.lock = threading.Lock()
        self.frames = queue.Queue(maxsize=8)
        self.closed = False
        self.close_reason = None
        self.output_seen = False
        self.last_speech = float("-inf")

    def speech(self, active, now=None):
        """Best-effort interruption, not a provider-generation boundary."""
        now = time.monotonic() if now is None else now
        with self.lock:
            if self.closed or not active:
                return False
            onset = now - self.last_speech > .2
            self.last_speech = now
            if onset:
                self.flush_locked()
            return onset

    def flush_locked(self):
        self.output_seen = False
        while not self.frames.empty():
            self.frames.get_nowait()
            self.counts["output_flushed_frames"] = self.counts.get("output_flushed_frames", 0) + 1

    def flush(self, now=None):
        with self.lock:
            self.flush_locked()


    def put(self, frame, now=None):
        if len(frame) != FRAME:
            raise ValueError("Invalid PCM size")
        with self.lock:
            if self.closed:
                return False
            self.output_seen = True
            try:
                self.frames.put_nowait((time.monotonic() if now is None else now, frame))
                self.counts["output_enqueued_frames"] = self.counts.get("output_enqueued_frames", 0) + 1
            except queue.Full:
                # A small clock-rate mismatch or timer jitter must not hang up the call.
                try:
                    self.frames.get_nowait()
                    self.counts["output_dropped_frames"] = self.counts.get("output_dropped_frames", 0) + 1
                except queue.Empty:
                    pass
                try:
                    self.frames.put_nowait((time.monotonic() if now is None else now, frame))
                    self.counts["output_enqueued_frames"] = self.counts.get("output_enqueued_frames", 0) + 1
                except queue.Full:
                    self.counts["output_dropped_frames"] = self.counts.get("output_dropped_frames", 0) + 1
            return True

    def read(self, now=None):
        with self.lock:
            if self.closed:
                return b""
            current = time.monotonic() if now is None else now
            while True:
                try:
                    at, data = self.frames.get_nowait()
                except queue.Empty:
                    return bytes(FRAME)
                if current - at > .2:
                    self.counts["output_stale_frames"] = self.counts.get("output_stale_frames", 0) + 1
                    continue
                duration(self.counts, "output_queue", at, current)
                self.counts["output_dequeued_frames"] = self.counts.get("output_dequeued_frames", 0) + 1
                return data

    def close_locked(self, reason='playback_gate_closed'):
        if not self.closed:
            self.close_reason = reason
        self.closed = True
        while not self.frames.empty():
            self.frames.get_nowait()
            self.counts["output_flushed_frames"] = self.counts.get("output_flushed_frames", 0) + 1

    def close(self):
        with self.lock:
            self.close_locked()

class ReceiveGate:
    def __init__(self, owner):
        self.owner = int(owner)
        self.sequence = None
        self.timestamp = None
        self.arrival = None
        self.resyncs = 0
        self.ssrc = None

    def reject_reason(self, packet, now):
        # Fixed enums only. Never return sender IDs, codec strings or payloads.
        if packet.user_id is None:
            return "identity_unmapped"
        if packet.user_id != self.owner:
            return "identity_wrong_caller"
        if packet.media_type != "audio":
            return "media_not_audio"
        if packet.codec != "opus":
            return "codec_not_opus"
        if packet.received_at is None or not math.isfinite(packet.received_at):
            return "arrival_missing_invalid"
        age = now - packet.received_at
        if age < 0:
            return "arrival_future"
        if age > .2:
            return "arrival_stale"
        if self.ssrc is not None and self.ssrc != packet.ssrc:
            return "ssrc_changed"
        if self.sequence is not None:
            delta = (packet.sequence - self.sequence) & 0xffff
            if delta == 0:
                return "sequence_duplicate"
            if delta >= 32768:
                return "sequence_reordered"
            sequence_delta = delta
        if self.timestamp is not None:
            delta = (packet.timestamp - self.timestamp) & 0xffffffff
            if delta == 0:
                return "timestamp_duplicate"
            if delta >= 2147483648:
                return "timestamp_reordered"
            if sequence_delta >= 64 or delta > 48000:
                # DTX advances RTP timestamps without advancing packet sequence.
                # Trusted arrival clock, unchanged caller/SSRC, and forward
                # half-range ordering are mandatory before accepting a rebase.
                wall = packet.received_at - self.arrival
                elapsed = delta / 48000
                if not (.75 <= wall <= 30 and elapsed <= 30
                        and abs(elapsed - wall) <= .25
                        and sequence_delta <= min(32767, math.ceil(wall / .02) + 64)):
                    return "sequence_gap" if sequence_delta >= 64 else "timestamp_gap"
        return None

    def check(self, packet, now):
        if self.reject_reason(packet, now) is not None:
            return False
        if self.sequence is not None:
            if ((packet.sequence - self.sequence) & 0xffff) >= 64 or ((packet.timestamp - self.timestamp) & 0xffffffff) > 48000:
                self.resyncs += 1
        self.ssrc, self.sequence, self.timestamp = packet.ssrc, packet.sequence, packet.timestamp
        self.arrival = packet.received_at
        return True
