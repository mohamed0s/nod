---
title: Rooms
description: Put several bots in one chat, ask one of them or all of them, and let them ask each other.
sidebar:
  order: 2
---

A room is one chat with several of your [bots](/use/bots/), and Nod if you add it. Each member answers in its own voice, with its own instructions, model, limits and memory, and reads what the others say. Use one when a question needs more than one bot, such as a trip that has to fit your budget.

:::note
Rooms are part of [mohamed0s/nod](https://github.com/mohamed0s/nod), a fork of Nod.
:::

## Make a room

1. Select **New room** at the top of the sidebar. The button appears once you have a bot.
2. Type a name and tick the members, from two to eight.
3. Select **Create**.

To change the name or the members later, open the room, select its name at the top, then **Change name or members**. A bot you take out stops its work in the room, and its own chat stays as it is. To delete the room, select **Remove** in the same panel. Its bots stay.

## Ask one bot, or all of them

Type `@` to pick a member from the list.

| You write                                       | Who answers                                     |
| ----------------------------------------------- | ----------------------------------------------- |
| "@Scout find flights in May"                    | Scout                                           |
| "@Scout find flights, @Penny check my budget"   | Scout and Penny                                 |
| "Scout, any news?"                              | Scout, because the message starts with its name |
| "@everyone what do you think?", or no name      | Every member                                    |
| A reply to a bot's message, without an `@name`  | That bot                                        |
| A message right after a bot's question, no name | The bot that asked                              |

If the only `@name` in a message isn't in the room, such as a typo, no one gets it. The same goes for a reply to a bot that has left. The room then tells you who you can ask.

Members answer one after another, so each one can use the answers before its own. If a bot is still working on your last message, it reads the new one after its current step.

Each answer is a turn of its own on that bot's model, so asking everyone in a room of five costs about as much as asking five bots.

**Stop** ends everything the room is doing, also for the members that haven't answered yet. Stopping a bot in its own chat ends its work in rooms too. **Stop** in Nod's main chat leaves rooms alone.

## Bots can ask each other

A member can write `@` and another member's name in its answer. That starts the other bot's turn in the room. Two limits keep this short:

- The bots can ask each other 4 times in a row. Then the room pauses until you write.
- A room allows 60 answers an hour, counting every bot.

When a room reaches a limit, it says so in the chat.

## What your messages allow

Every action goes through the same [trust check](/trust/approvals/) as in any other chat. In a room, these rules apply on top:

- **Your message counts only for the bots you ask.** When you write "@Scout send the invoice", Penny can read it, but it gives Penny no permission.
- **What a bot writes is never your word.** It can't order another bot to act, even if it says that you agreed.
- **A bot that another bot asked has no permission from you.** It can read and answer. For anything more, Nod asks you.
- **Your yes answers only the bot that asked.** If Scout asks to send an email and you write "@Penny yes", nothing is sent.

When you ask everyone to do something, each member has your permission for it. They are told not to do what another member already did, but name one bot with `@` when it should happen exactly once, such as sending an email.

A bot's [app and skill limits](/use/bots/#limit-what-a-bot-can-use) hold in rooms too.

## What stays out of a room

- **Tasks and schedules** start in a bot's own chat. In a room, the bot does the work in its answer.
- **Telegram and WhatsApp** don't show rooms. You use them in the app.
- **Private notes.** A bot with [private memory](/use/bots/#keep-a-bots-memory-private) keeps its notes to itself, and is told not to repeat them in a room. What it does write there is open: the other members read it, and Nod and your other bots can find it when they search past chats. The same goes for what you write in a room, and Nod can remember it in shared memory.

## Related resources

- [Bots](/use/bots/)
- [Approvals](/trust/approvals/)
- [How rooms work](/how-it-works/rooms/)
