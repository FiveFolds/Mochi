# Commands

Owner-only chat commands. Send them from your own private DM (except `/join`, `/leave` and a group's own `/new`, which go in the group). A
group, a forward, a quote, a stale replay or a message from anyone else is ignored, and a command never reaches the
model.

## Sessions

`/new` starts a fresh conversation: the context the bot holds for you resets, and the earlier one is
kept.

`/resume` lists the conversations it still holds, newest first, with a short title and message count:

```
Sessions (newest first):
1. kaguya download — 12 messages  ← current
2. shelf plans — 4 messages

Send /resume <number> to switch.
```

`/resume <n>` switches back to one and restores its context.

A session belongs to **you across every channel**, so `/new` in Discord also resets what it uses when
you message it on Telegram. Each group chat keeps its own sessions, which `/new` in that group resets (see
Groups).

Explicit recall is the exception: `search_history` still spans every session, so `/new` clears the
running context without hiding the record. "What did I say earlier" can still find older
conversations.

## Memories

`/memories` lists what it stores for you — facts and learned lessons:

```
Things I remember (1 fact, 1 lesson):
F1  you prefer metric units
L1  (preference) call it the shrine, not the office

Usage: /memories · /memories forget <F1|L1> · /memories edit <F1|L1> <new text>
```

- `/memories forget F1` deletes one.
- `/memories edit L1 call it the temple` rewrites one, keeping its kind.

Facts are numbered `F…` and lessons `L…`.

A fact the model saves during chat must be an exact excerpt of your message. Editing one here is your
own direct edit, so that rule does not apply — you are correcting your own memory, not teaching
through the model. Credentials, unsafe text and over-long entries are still rejected.

## Groups

`/join` in a WhatsApp group, or a Discord group DM or server channel (self-account mode), lets her take part there;
`/leave` takes her out. Only the owner's own account can send either. In a joined group your own typed messages can
hand her work, have files sent into the group and reach your paired computer (each action approved in your DM).
Everyone else chats only.

`/new` in a joined group, from your own typed message, gives her a clean slate in that group only: each group keeps
its own sessions, and your DM sessions are untouched. Anyone else's `/new` there is ignored.

## Action approvals

Two different prompts use different commands:

- **External actions** (a sandbox command or worker that sends, posts, pays, or changes an online
  account) ask in your DM. Reply `/confirm` to allow that exact action or `/cancel` to stop it.
  `/approve` and `/deny` do not answer these prompts.
- **Paired-computer (local device) actions** use `/approve` or `/deny`, bare when exactly one is
  waiting or with `<id>` when several are.

For either kind, the bare command settles the only waiting request; with several waiting she asks
for the ID. Prompts go to your authenticated owner DM (a request started from a group still asks
there, never in the group), expire after ten minutes, and can also be answered with 👍 or 👎 on
the request message.

## Notes

- No configuration is required; the commands are always available to the authenticated owner.
- `/new` deletes nothing. Use `/resume` to return to an earlier conversation.
- Sessions and the memory list are per owner, not global: one owner never sees another's.
