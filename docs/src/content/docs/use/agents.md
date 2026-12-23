---
title: Agents became bots
description: What happened to the agents of this fork of Nod when n8n's bots replaced them.
sidebar:
  order: 12
---

:::note
This page is about [mohamed0s/nod](https://github.com/mohamed0s/nod), a fork of Nod. The fork used to have its own agents. It now uses n8n's [bots](/use/bots/).
:::

The first time this version starts, each agent becomes a bot with the same name, picture, instructions, model and chats. Nothing is deleted: the agent records stay in the database.

Schedules that ran as the agent stay with Nod, because a bot's own schedules report only in its chat in the app. They keep their model, follow the bot's instructions, and still send their results to Telegram or WhatsApp. If you remove the bot, they go on without its instructions.

A few things look different:

- **Names** hold 24 characters. A longer name is shortened.
- **Job** holds 80 characters. A longer description is shortened there and kept whole at the start of the instructions.
- **Instructions** longer than 2,000 characters keep working, but you need to shorten them before you can save a change to them.
- **An agent without its own model** gets the model Nod used when it moved.
- **A GIF picture** is replaced by the agent's emoji.

- **A Telegram topic** that belonged to the agent is free again: what you write there starts an ordinary chat. To reach the bot from your phone, write `@` and its name to Nod.

The fork's group rooms, memory of its own per agent, and app and skill limits per agent aren't part of bots. A group room becomes an ordinary chat.

## Related resources

- [Bots](/use/bots/)
- [Tasks](/use/tasks/)
