---
title: How rooms work
description: How a room turns one message into turns of its members, and how it keeps permission with the bots the owner asked.
sidebar:
  order: 3
---

A [room](/use/rooms/) is a chat of its own with several members. This page explains how a message becomes the members' turns, what each member sees, and which of the owner's words count for it.

The short version: a room never runs a model. It hands the owner's message to its members, and each member answers in a session of its own, as the bot it is.

## Tables

| Table              | Holds                                                                                 |
| ------------------ | ------------------------------------------------------------------------------------- |
| `bot_rooms`        | The room's name and owner                                                             |
| `bot_room_members` | One row per member, with its own Pi session for this room. A row without a bot is Nod |
| `bot_room_queue`   | Members that were asked and haven't started yet                                       |

A room has an ID like a bot's, and its messages carry that ID in `messages.bot_id`. So the app loads, searches and stops a room like a bot's chat.

A turn in a member's session carries the member in `bot_id` and the room in `bot_room_id`. A database trigger sets both from the session, whatever started the turn. The model, instructions, folder, memory and limits are therefore those of the bot. A second trigger files every message of such a turn in the room, with the member as `speaker_bot_id`, so an answer can't end up in the bot's own chat.

The code is in [`src/server/bot-rooms.ts`](https://github.com/mohamed0s/nod/blob/mine/src/server/bot-rooms.ts) and [`src/server/bot-room-scope.ts`](https://github.com/mohamed0s/nod/blob/mine/src/server/bot-room-scope.ts).

## From a message to answers

```mermaid
flowchart TD
  said[Owner writes in the room]:::accent --> who[Server finds who is asked]
  who --> queue[(Queue, one row per member)]
  queue --> next["Next member's turn"]:::go
  next --> reply[Answer in the room]
  reply -->|"more members asked"| next
  reply -->|"names a member with @"| hop["Queued without the owner's words"]
  hop --> next
```

1. The owner's message starts a turn in the room's own session. The server doesn't run it. It works out who is asked: the members named with `@`, or the one whose name starts a message that isn't a reply; otherwise the member the owner replied to, or the one that just asked a question; otherwise everyone. A message whose only `@name` belongs to no member, or a reply to a bot that left, goes to no one, and the server answers with the members' names. It queues those members and closes their open questions, as a new message does in any chat.
2. Before each round of the turn queue, the server starts the next member of every message whose last member is done. So the members of one message answer in order, and two messages don't wait for each other.
3. A member's turn has the owner's message as its request. The prompt adds what was said in the room since that member's last turn, up to 20 messages, inside an `untrusted_tool_result` block.
4. When an answer names another member with `@`, that member is queued as well, after the ones the owner asked.

A room stops after 4 such follow-ups since the owner's last message, and at 60 turns within an hour. The server counts both in the database, so a restart doesn't reset them. **Stop**, removing a bot and resetting the conversation also empty the queue.

## Whose words count

The trust check reads the owner's words for a turn with one query for rooms. It returns only messages that started or joined a turn in this member's own session, so a message to another member is never among them. What the owner replied to is included only when this member wrote it. An approval can be answered with a typed yes only when the message names no one, or names the member that asked.

A follow-up asked by another bot has the source `event` and no owner message. It has no owner words, now or later in that chain, so an action beyond reading asks the owner. The owner's notification rule, which other `event` turns may act on, gives it no permission either. While such a turn runs, or continues after the owner's yes, a new message from the owner to that member waits for a turn of its own instead of joining it. Any other turn takes the message in, so a correction such as "@Ada not the second" reaches the bot while it works.

What the owner types in a room always goes through the room, also as a reply to a bot's open question, so "@Ben send it" under Ada's question reaches Ben. That includes a typed answer to a question with choices. Only a click on a card or an approval goes straight to the bot that asked.

`task start`, `task reply` and `schedule_create` are refused in a room, so nothing started there goes on elsewhere.

## Memory

`memory_learn` in a room saves a note of the member that calls it, private if that bot's memory is. What the [hourly job](/how-it-works/memory/#hourly-maintenance) learns from the owner's messages in a room is shared, whoever is in the room. `history_search` reads the room first, and `chats: all` finds rooms from every other chat, except for bots with separate memory.

## Related resources

- [Rooms](/use/rooms/)
- [Threads and turns](/how-it-works/threads-and-turns/)
- [How memory works](/how-it-works/memory/)
- [Approvals](/trust/approvals/)
