---
title: Bots
description: Add bots for focused jobs, each with its own chat, avatar, job, model and instructions.
sidebar:
  order: 2
---

Nod is your main assistant. Bots are helpers you add for one job, such as bills or travel research. Each bot has its own chat, name, avatar, job, model and instructions, and works on its own.

You don't need bots. If you never add one, Nod works exactly as before.

If you finished setup before bots arrived, Nod shows a short **Meet your Nods** window once. **Create a new Nod** opens the same window as **+**, described below. **Maybe later**, **Esc** or the close button hide it for good, on every device. People who finish setup after bots arrived don't see it.

## Add a bot

Select **+** at the top of the sidebar. Nod suggests a name, so keep it or type your own; you can rename the bot later. Pick an avatar and select **Create**. Its chat opens with a short hello from the bot, so you can tell it what to do. If [memory](/how-it-works/memory/) is on, the bot can also ask what it should help with most, offering up to three areas taken from your recent messages to Nod and its bots. Pick one to send it as your request, or type your own answer. The ideas skip areas your other bots already cover, and sensitive topics unless you allowed them in memory. They appear only until you first write to the new bot. A new bot starts on the same model as Nod until you pick another in its settings.

You can also ask Nod or any bot in chat, for example "Make me a bot called Penny that tracks my bills and sends a weekly Monday 9am summary." When created from chat, the bot opens with a tailored hello reflecting its job, and any schedule you asked for is activated right away in that bot's chat.

## Talk to a bot

Open a bot in the sidebar and write in its chat. Its questions, approvals and answers stay in that chat. On Telegram, each bot can have [its own topic](/use/channels/#telegram-topics), so you can talk to it from your phone too. A bot can start [tasks](/use/tasks/) and [schedules](/use/schedules/) like Nod, and their results come back to its chat. Nod stays at the top of the sidebar, and the bot with the newest message moves up to sit just below it. A dot marks a chat with new messages.

Select the name at the top of a chat to open its panel. **Tasks** shows that chat's open tasks, the ones that need you first, how many it finished today, and its schedules. Select a task or schedule to open it in a window with its details and controls, **See all** for every task, or **Manage** for all of that chat's schedules and ideas for new ones. **Settings** has its model and instructions, and how full its [context](/use/chat/#see-how-full-a-chat-is) is. The panel opens by itself the first time a chat gets a task or a schedule. While it's closed, the name at the top shows when a task is running or needs you. When a chat saves a schedule, **See schedule** under its reply opens it in the same window.

## Give a bot work from main chat

Type `@` in main chat and select a bot. Use the arrow keys and Enter or Tab, or select a name with the pointer. Press Escape to close the list. You can also type the full name.

Nod reads your message first. For example, after you discuss a trip, write “Have @Scout check those flights.” Nod uses the conversation to explain the job to Scout. “Rename @Scout to Atlas” changes the name instead. Nod can also assign work when it clearly matches a bot's job. If the match is unclear, Nod handles it.

Each assignment is a saved task in both chats. Select **Needs you** to answer or approve right from main chat without leaving it (browser handoffs open the bot's chat). The bot posts its answer in both chats. Reply to the task or its answer in main chat to continue. If you continue a finished task in the bot's chat, the new answer stays there.

For one combined answer, try “Have @Scout check flights and @Penny check my budget, then compare the options.” Nod posts one message in main chat for the combined task. Each bot keeps its report in its own chat. If you stop one assignment, Nod uses the other results. If you stop the combined task, Nod stops all its open assignments.

To stop one task, open it and select **Stop**. “Stop @Scout” stops all of Scout's current work, including work you started in Scout's chat. **Stop** in main chat stops Nod and its assignments. It leaves independent bot work and future schedules alone.

## Ask several bots in one chat

Make a [room](/use/rooms/) to have several bots, and Nod if you like, answer you in the same chat. In a room, bots can also ask each other for their part, within fixed limits.

## Send a draft manually

Outside a room, bots don't assign work to each other. When a bot or Nod writes something another bot should work on, such as a draft for your writing bot, it shows the text with a **Send to** button in that bot's avatar and color. Select it to send the text in that bot's chat as your message without leaving this chat; the button then becomes **Sent to**, which opens that chat when you want to check on it. If that bot is waiting for your answer in its own chat, Nod asks you to answer there first instead of sending over it. Read the text first: once sent, it counts as your words, like anything you type. If you keep talking here instead of sending it, the button hides. `/clear` works in Nod's chat only.

## What each bot owns

Each bot writes only its own things and can read everyone's, Nod's included, unless you [keep a bot's memory private](#keep-a-bots-memory-private).

| Its own   | What it holds                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Memory    | What it learns from your own messages in its chat is saved in your one [memory](/use/memory/) as its notes. Every bot reads every note unless you make one bot's memory private, and each note's details show the chat it came from. Only that bot, or you in **Settings > Memory**, can change its notes. Memory never saves app content automatically; synced context from apps goes in the bot's workspace folder and team note below, which every bot can read. |
| Folder    | Its files in the [workspace](/use/workspace/) live in `bots/<id>`. Nod and every other bot can read and copy them (including any synced notes or briefings), but not change them.                                                                                                                                                                                                                                                                                   |
| Team note | A short note in the workspace's `team` folder on what you asked it, what it owns, its output files and what it found. Ask any bot "What is Penny working on?" and it checks Penny's live status and note.                                                                                                                                                                                                                                                           |

Your apps, Vault, rules and settings are shared: bots use them with the same [approvals](/trust/approvals/) as Nod. Bots also read and follow Nod's guides and skills, and save and fix skills the same way Nod does. You can [limit the apps and skills](#limit-what-a-bot-can-use) of each bot.

## Limit what a bot can use

A bot starts with every connected app and every skill. To narrow that, select the name at the top of its chat, open **Settings**, then select **Apps** or **Skills**. Turn off **All connected apps** or **All skills** and tick what the bot may use. If an app has several accounts, you can tick single accounts. With nothing ticked, the bot can use none. An app you connect or a skill you add later stays off for that bot until you tick it.

Nod's server enforces the limit in the bot's chat, tasks and scheduled runs. It refuses every action, search and read in another app, and checks again right before an action you approved runs. A limit only takes things away. What the bot may still use goes through the same [trust check](/trust/approvals/).

You can also ask in chat, for example "Let Scout use only Google Calendar." A bot can't lift its own limit. If your words don't cover the exact change, Nod asks you first and shows what the bot may use now and after it.

| Limit  | What it covers                                                                                                                                         | What it doesn't cover                                                                                                                                                                                                                   |
| ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Apps   | Actions, searches and reads in connected apps, connecting an app from the bot's chat, and Gmail in [job search](/use/job-search/)                      | The [browser](/use/browser/), your own Chrome, saved sign-ins, [files](/connect/local-files/) and [apps](/connect/computer-use/) on your computer, and files that Nod or another bot saved in the workspace                             |
| Skills | [Skills](/use/skills/) that Nod learned or you added, Nod's built-in task guides, and the tool that comes with a guide, such as the job search records | The basics every bot needs: connected apps, schedules, files, cards, video links and help about Nod. A limited bot can fix only the skills you ticked and can't save new ones. Nod can still learn a skill from the bot's finished work |

So a bot without Gmail can still open a mail website in the browser when you have a saved sign-in for it. A new limit also doesn't erase what the bot read before.

## Keep a bot's memory private

A bot's notes start out shared. To change that, select the name at the top of its chat, open **Settings**, then select **Memory**.

| Setting      | Who reads the notes from this bot's chat | What this bot reads                               |
| ------------ | ---------------------------------------- | ------------------------------------------------- |
| **Shared**   | Nod and every bot                        | Every note, except those of bots you made private |
| **Private**  | Only this bot                            | Its own notes and the shared ones                 |
| **Separate** | Only this bot                            | Only its own notes, not even what you told Nod    |

You always see every note in **Settings > Memory**, where a private one says **Only** and the bot's name. You can edit it there, and it stays private. The setting covers all of the bot's notes, old and new. You can change it back and forth without losing any: **Shared** opens the bot's notes to the others again, and **Private** closes them again.

A private or separate bot's chat stays closed too. Nod and the other bots can't find its messages when they search past chats, and Nod doesn't use them for schedule ideas, a new bot's first ideas or updates about your open tasks. They see how many tasks and schedules the bot has and when a schedule runs, but not their titles, instructions or results. A separate bot can't look into the other chats either.

With [Telegram topics](/use/channels/#telegram-topics) on, a private bot also writes to you in its own topic on Telegram.

Some things stay readable by Nod and every bot: the bot's files, its team note, what it posts in main chat or in a [room](/use/rooms/), and work you gave it from main chat. If you ask Nod to change something of a private bot, that request and its record belong to Nod's chat. Nod can pause one of its schedules or change when it runs, but it can't rewrite the instruction, because it can't read what it would replace. Ask for that in the bot's own chat, or edit it in **Scheduled**. When Nod asks you about such a schedule, it can't say its title, so it names it by when it runs and when it was created, for example "(private) every day at 09:00, created 2 January 2026 at 14:05". Its details in the app show the same date. A [skill](/use/skills/) Nod learned from its work is shared as well, and Nod is told to leave personal details out of it. What another bot read or wrote before you made the setting stays where it is.

You can also ask in chat, for example "Keep Penny's memory private." Nod asks you first if your words don't cover the exact change.

## Change a bot

Select the name at the top of a bot's chat to open its panel. Change its avatar or name at the top, and its model, instructions, apps, skills and memory under **Settings**. The model list names the account each model comes from, so two connections to the same provider stay apart. Select **Instructions** to read and edit them in full. To change only its name and avatar, right-click it in the sidebar and select **Edit nod**. An avatar is an emoji, or an image you upload or generate. A 3D avatar is a character folded from paper, in the color you pick. Under **Style** in the avatar editor, choose **Paper** for folded card with light and shadow, or **Flat** for plain shapes; the choice applies to every avatar on this computer. A 3D avatar moves while its bot works and rests while it's idle, with a blink or a glance now and then. Point at it and it looks at your pointer; select it and it reacts. If your computer can't draw the 3D avatars, Nod shows each bot's first letter instead and tries again a week later. A bot with a 3D avatar also gets its avatar's color in its chat: your messages, links, buttons and the message box take that color, so you can tell its chat apart from Nod's at a glance. You can also ask Nod or any bot in chat, for example "Rename Scout to Atlas", "Tell Penny to keep answers short", or "Pause Penny's Monday summary." Instructions guide a bot and never approve an action.

## Remove a bot

Right-click it in the sidebar and select **Remove**, or select **Remove** at the bottom of its **Settings** tab, then confirm. You can also ask Nod or any bot in chat — deleting a bot always asks you to confirm first. Removing stops its chat, tasks and commands, closes its browser window, and deletes its schedules, browser downloads and team note. Its files stay in the workspace, and the notes it saved stay in your [memory](/use/memory/) — you can remove them in **Settings > Memory** or ask Nod or another bot to forget them. If its memory was private, only you can still read those notes, and you remove them in **Settings > Memory**. If part of the clean-up fails, Nod retries it.

## What stays with Nod

On [Telegram and WhatsApp](/use/channels/), you can tag bots in messages to Nod. Every action a bot takes goes through the same trust check, payments and sign-ins come to you for approval, and no bot sees a saved password, code or card. A "yes" in one chat can't approve what another chat asked.
