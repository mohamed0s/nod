---
title: Agents became bots
description: What happened to the agents of this fork of Nod when n8n's bots replaced them.
sidebar:
  order: 12
---

:::note
This page is about [mohamed0s/nod](https://github.com/mohamed0s/nod), a fork of Nod. The fork used to have its own agents. It now uses n8n's [bots](/use/bots/).
:::

The first time this version starts, each agent becomes a bot with the same name, picture, instructions, model and chats. Schedules that ran as the agent now belong to the bot. Nothing is deleted: the agent records stay in the database.

A few things look different:

- **Names** hold 24 characters. A longer name is shortened.
- **Job** holds 80 characters. A longer description is shortened there and kept whole at the start of the instructions.
- **Instructions** longer than 2,000 characters keep working, but you need to shorten them before you can save a change to them.
- **An agent without its own model** gets the model Nod used when it moved.
- **A GIF picture** is replaced by the agent's emoji.

The fork's group rooms, memory of its own per agent, and app and skill limits per agent aren't part of bots.

## Related resources

- [Bots](/use/bots/)
- [Tasks](/use/tasks/)
