---
title: Track tasks
description: Track work in chat and manage recurring work on the Scheduled page.
sidebar:
  order: 2
---

Each task has its own chat. **Chats** at the top of Nod's chat opens a list with **Main** and one chat per task, so you can follow and continue each piece of work on its own. In **Main**, a chip under Nod's message and one tasks line at the end of the chat show what your tasks are doing and what needs your attention. The **Scheduled** page holds open and finished tasks, schedules and their recent runs. Select **New schedule** to open chat, where Nod helps you decide what to do and when.

Nod keeps quick answers, simple lookups and status questions in chat. It also uses chat to set up [schedules and reminders](/use/schedules/) or to do short work in your apps, such as sending a few emails. It starts a saved task for substantial work, including multi-step work it can finish in one sitting, such as research across sources, checked comparisons or report creation, and for an outside wait, such as a person, a reply or an action elsewhere, or work you ask it to track. Nod starts the task and lets it finish the assigned work.

| You write                              | What Nod does                    |
| -------------------------------------- | -------------------------------- |
| "What time is my next meeting?"        | Answers in chat.                 |
| "Compare hotels in Copenhagen."        | Starts task A.                   |
| "Also prepare my meeting notes."       | Starts task B while A continues. |
| "For the hotels, only near the metro." | Updates task A.                  |
| "How are the hotels going?"            | Reports task A's status in chat. |

The main chat stays available while tasks work. Each task keeps its goal and history, and its start message is its acknowledgement. Write in the task's chat to correct it or add a related update. A question about its progress is answered in chat.

Tasks share one [workspace](/use/workspace/#one-workspace-for-all-tasks), owner memory, rules, Vault, connected apps and schedules. Each task has its own working folder and saved session. Each chat also keeps its own history: Nod reads only the chat you're writing in, and looks at another chat only when you ask it to search all your chats. See [Task sessions](/how-it-works/task-sessions/) for the architecture.

## The chat list

You talk to Nod in one place, **Main**, the way you talk to each [bot](/use/bots/) in its one chat. Most of the time that's all you need. When you want to follow a single piece of work, select **Chats** at the top of Nod's chat: the list opens to the left of the conversation and stays open until you select **Chats** again. The number on the button counts chats with unread replies.

**Main** is your ongoing conversation with Nod. Below it, every task of this conversation has its own chat, grouped by state:

| Group         | Chats in it                                                         |
| ------------- | ------------------------------------------------------------------- |
| **Working**   | Tasks that are queued, working, waiting on someone or checking back |
| **Needs you** | Tasks with a question, an approval, a check-in or a failure         |
| **Done**      | Tasks that finished or were stopped                                 |

Select a chat to open it. A task's chat shows only that task. Its card sits at the top with its status, steps, activity and **Stop this task**, and the chat's [model](#choose-the-model-for-a-chat) under it. Below it are the task's own messages, questions, approvals and results. Whatever you type there goes to that task, and the composer's Stop control stops only that task. Only Nod's own tasks get a chat of their own: a [bot's](/use/bots/) tasks stay in the bot's chat. In the web app run from source, **Open the live browser** under the card opens that task's browser view in a new tab.

A number next to a chat counts its unread replies, and the badge on **Chat** counts them all. Reading **Main** doesn't mark a task's replies as read; opening that task's chat does. A task's chat is marked read for all your devices at once, and the desktop app's Dock badge counts the same replies.

**Main** shows your conversation with Nod and the card of each task it started. To open a task's chat, select **Open chat** on its card or its pulsing dot above the message box. A task's questions, approvals and results appear in its own chat, not in **Main**.

### Start a new chat

Select **Chats**, then **New chat**, and type what you want. Your first message starts a task directly, without going through the main chat. The chat is named after the first line of your message until Nod first replies; then it gets a short title of a few words in your language, unless you've already renamed it. When Nod has your message, the app opens the new chat. You can start several new chats, and they run at the same time.

A new chat never answers anything outside itself. A "yes" in a new chat starts that chat. It doesn't approve an action that another chat or the main chat is waiting on.

### Choose the model for a chat

Each chat runs on a model. Under a task's card, **Model** shows the chat's own model, or **Default** with the model it uses when it has none: your chat model from **Settings > Models**, or for work Nod started on its own, the model for that kind of work. Select **Change** to choose any connected text model for this chat, or **Default** to go back. Give simple chats a lighter model and risky ones a stronger model. The change applies from the chat's next turn; a turn that's already running keeps its model. Finished chats keep their model when you continue them.

In a new chat, select **Change** beside **Model** before you send your first message, and the chat starts on that model. Without its own model, a chat uses the one in **Settings > Models**.

You can also tell Nod in a chat, for example "Use Opus for this chat", in the web or desktop app, or in the chat's Telegram topic. Nod changes that chat's model, not your default, and asks you first when your words don't cover the change. To change your default from a task's chat, say so, for example "Make Opus my main model".

### Continue or close a chat

Finished chats stay in the list under **Done**. The ones that haven't changed for a week fold under **Show older**, unless they have unread replies. Open one and type to continue it in the same saved session. It reopens and moves back to **Working**.

To hide a finished chat, open its options menu (**…**) and select **Close chat**. Only finished or stopped chats can be closed, so stop a task first to close its chat. If you write to a closed chat again, for example after opening one of its messages from search, it comes back to the list.

### Rename a chat

Open a chat's options menu (**…**) and select **Rename**, double-click the chat, or select it and press F2. Type the new name, then press Enter or select anywhere else to save it. Escape keeps the old name. Nod never replaces a name you chose. With [Telegram topics](/use/channels/#telegram-topics) on, the chat's topic gets the new name too.

## Scheduled work

When you ask Nod to check something at a later time, it saves a [schedule](/use/schedules/). For example, you can ask Nod to send a message now and check for a reply in ten minutes. The first task can finish before the check runs.

An open task can also have a **Next check** for work in progress. Nod uses one of these methods for each check. It does not need both.

Open **Scheduled** to review upcoming schedules and tasks. Schedules come first, then open tasks that aren't running in chat, such as a task that needs you, is waiting on someone or checks back later, or one Nod started on its own. A queued or working task stays on the chat's tasks line. Expand **Finished** for tasks that are done or stopped, and **Inactive** for paused schedules. Select a schedule’s name for its runs. See [Schedules](/use/schedules/).

![The Scheduled page with a working task and a task that needs you above two recurring schedules, each with its model, and three ideas for another schedule.](../../../assets/screens/scheduled-open-tasks.png)

Select **Rules** to ask Nod in chat to show the rules that apply to every task. Tell Nod in chat what to change.

## What a card shows

| Part           | What it tells you                                                                     |
| -------------- | ------------------------------------------------------------------------------------- |
| Title          | The task in a few words                                                               |
| Status         | Where the task stands, such as **Working** or **Needs you**                           |
| Now line       | What Nod is doing, with the website it's working in, or the question it asked you     |
| **Waiting on** | Who Nod is waiting for, and how, such as an email reply                               |
| **Next check** | When Nod will look again                                                              |
| **Done when**  | What finished looks like                                                              |
| **Model**      | On **Scheduled**, the model the task uses. Select **Change** to give it its own model |

When Nod starts a task, a chip under its message in **Main** says **Task started** with the task's title. The chip follows the task's [status](#statuses), such as **Needs you**, **Finishing**, **Task done**, **Task failed** or **Task stopped**. Select it while the task is active to open the task's card or, once it's done and has an answer, to jump to that answer. The task's own chat shows the same card at the top, with a live line while it works: the current step, the website or app it's working in, and how long it has been quiet. A task that is waiting, checking back, failed or finished keeps its chip in chat, and its card with every control is on **Scheduled**.

Open tasks show at the bottom of the chat, next to Nod's avatar. When Nod isn't replying in the chat, that line shows one task: its title and current step, or that it needs you and its question. A task that needs you comes first. Select the line to open that task's card. A small badge on Nod's avatar counts the other open tasks, and shows **?** when one of them needs you. While Nod replies, the line shows the reply and the badge counts every open task. Select the badge, or the count at the top of the chat, to open Nod's panel with all its tasks. The card shows the task's question when it needs you or what it is doing now, its plan as a checklist with how many steps are done, **Details** for when it counts as done, **Reply** and **Stop**. Nod's status line stays on one line until you open it. Hover over it or select it to read a long step in full. Selecting it also shows its recent steps.

The live line keeps up to four recent completed steps, with the newest first. Tool calls under the same progress update share one entry; calls without a progress update appear separately. These details start closed for each turn. Select the line to show or hide them. This control works separately from the task's details.

On **Scheduled**, task details start closed, including failed tasks. The title, status, and current summary stay visible. Select the preview's title to see its controls and, when it has planned steps, its plan as a checklist; select it again to close it. Inside, **Show activity** lists Nod's steps and messages with its tool steps in between, never private model reasoning.

Tasks Nod starts on its own, such as a reply your notification rule asks for, show the same line on their card, with no typing indicator or chat status line. Useful, verified milestones arrive as chat messages, with what is complete and what remains.

The progress indicator shows the task title above its current step. Both wrap so you can read the full text.

![Nod's chat with a Task started chip under its message and 2 tasks running · 1 needs you at the end of Nod's status line.](../../../assets/screens/task-sessions-chat.png)

## Reply or stop one task

In the web and desktop apps, open the task's chat and type to continue that task. Each message there replies to the chat's latest message from Nod, so a "yes" answers that task's own question or approval. In Telegram and WhatsApp, use their reply controls on the task's first message, a question or a result. With [Telegram topics](/use/channels/#telegram-topics) on, write in the task's topic instead; it works like the task's chat in the web and desktop apps. A message in **Main**, in Telegram's General or Main topic, or without a reply target in a chat app, goes to the main chat. Nod can send that message to one or more open tasks when your intent is clear. If the target is unclear, Nod asks. To pick up a finished or stopped task, write in its chat, or reply to one of its messages in a chat app.

Say "Try again" just after Nod reports the result of a task you requested. In the web and desktop apps, say it in that task's chat. In a chat app, the result must be in that chat. Nod continues the task with your original request and checks whether an action already happened before repeating it.

When a task waits for you in its browser, its card in chat and its preview on **Scheduled** show **Open browser**, which takes you to the live page. See [Take over the browser](/use/browser/#take-over-the-browser).

An owner update has a revision. **Owner update queued** means the task has not received it at an execution boundary. An outside action that has already started can still finish. Other tasks continue while one task waits for your answer.

Open a task's card from the tasks line or its chip, or its preview on **Scheduled**, and select **Stop** to stop that task and its helpers, or use the Stop control in the task's chat. Other tasks continue. A reply to that task that Nod was still handling is saved as stopped and doesn't reopen it, and a recording still being transcribed for it is cancelled and stays ready to send again. When a task asks you to approve an action, **Skip this step** declines only that action and the task goes on with its other work; **Stop the task** stops it. The Stop control in **Main** stops active work and closes all open tasks. You can also ask Nod in the main chat to stop one task, or all background work, including scheduled runs and app checks. Reset also closes the old thread's open tasks.

A stopped task says why it stopped, such as _You stopped all work in chat_, _Nod stopped this task from chat_ or _Its schedule was changed, paused or deleted, or started a new run_. The reason shows on its card, and its activity ends with it. When Nod closed the task itself, the card shows Nod's result, with the reason next to the time it stopped. Replying to a stopped task reopens it and clears the reason.

A task checks in when its spending since your last message to it passes the check-in amount, $5 by default, and asks whether to keep going. Tell Nod in chat to change the amount. See [Task check-ins](/use/spending/#task-check-ins).

## Rename a task

On **Scheduled** or at the top of the task's chat, open its preview and select its title in the details. Change the display name, then select **Save**. Its chat gets the same name. The task goal and original request stay the same. **Cancel** or Escape discards the edit.

## Inspect task activity

On **Scheduled** or at the top of the task's chat, open a task preview and select **Show activity**. The details show planned steps, Nod's steps and messages, and the tool and helper steps between them, such as _Searched the web_ or _Gmail: send email_. Select **Open chat** to open the task's chat.

![An expanded task with steps, activity from tools and helpers, and task controls.](../../../assets/screens/task-sessions-activity.png)

To see the commands the task ran in Nod's workspace, select **Show commands**. See [Watch Nod's commands](/use/workspace/#watch-nods-commands).

## Read task results

A task delivers its result where you asked for it. When you ask for something a connected app holds, such as a sheet, a document or email drafts, Nod creates it in that app even if you don't name it. Research, guides, plans and other long reports come as a Markdown document with a short message giving the main finding, and long answers outside a task come the same way. If you ask for the result in the chat itself, Nod writes it there in full. With the WhatsApp Cloud API, open Nod to read the document. A follow-up, such as completing a sign-in, continues the same saved session.

Every longer task you request uses the same [feedback rule](/use/chat/#feedback-during-long-tasks), with any tool or source. It balances useful early results against missing context and interruptions, and follows your delivery instructions. A result must be checked and useful on its own. The task states what it checked and what remains uncertain, then continues the full task. Later related findings arrive together. Routine activity stays on the task's live line. An acknowledgement, repeated finding, or elapsed time alone does not trigger a result message.

![A completed task with a Markdown document result in chat.](../../../assets/screens/task-sessions-result.png)

Select the file to read it in a panel next to the chat. Select **Download** to save it. Press **Escape** to close the panel. See [Get files from Nod](/use/workspace/#get-files-from-nod) for every file type the panel opens.

Nod previews Markdown files up to 4 MB. For a larger file, select **Download**.

![A task result open in the panel next to the chat, showing a Markdown document with a comparison table and assumptions.](../../../assets/screens/task-sessions-document.png)

On **Scheduled**, the card of a task that is done has **Schedule task**, which turns the same work into a [schedule](/use/schedules/). Open [Usage](/use/spending/) to review the task's cost and recorded app actions.

## Use tasks on mobile

Mobile web shows the same chip and tasks line, with a shorter summary such as "2 tasks · 1 needs you". **Chats** opens the chat list above the conversation. Select the tasks line to open a task's card, or open a task's chat to read its steps, write to it or stop it.

![Mobile web chat with a Task started chip and 2 tasks · 1 needs you next to Nod's status line.](../../../assets/screens/task-sessions-mobile.png)

## Telegram and WhatsApp without a task page

Telegram and WhatsApp show each task as messages Nod writes in your language. The first one says what it is starting. Questions, approval requests and the result reply to that message, so they stay linked to the task.

Use the chat app's **Reply** control to send an update or answer to a task. Other messages go to the main chat. These commands answer from Nod's task records, and Nod words the reply:

| Command   | Result                                                                                                             |
| --------- | ------------------------------------------------------------------------------------------------------------------ |
| `/tasks`  | List open tasks and their current state.                                                                           |
| `/status` | Show each open task's goal, steps and current state. Reply to a task message to see only that task.                |
| `/stop`   | Stop all active work and close open tasks. Reply to a task message with `/stop` to stop only that task.            |
| `/clear`  | Start fresh main-chat context and a clean view. Independent tasks keep running. Previous messages stay searchable. |

The task list sends one message per task. You can reply to that message, the task's first message, a question, a file, a result or a status response. If Nod cannot match a reply to a task, `/stop` asks you to select a task. It does not stop all work.

A status message that shows a pending question keeps a link to that exact question. Your approval applies only to the saved action it shows. An old status message cannot approve a later action.

With [Telegram topics](/use/channels/#telegram-topics) on, each task has its own topic, including chats you start in the web or desktop app. Its messages, questions, approvals, files and result arrive there. The main chat stays in General, or in a topic named **Main** when BotFather lets you create topics. Anything you write in the topic goes to that task, without the Reply control, and `/status` or `/stop` there applies to that task only. A topic you start yourself becomes a new chat. A task started inside a scheduled run stays with that run.

Telegram, WhatsApp and web use the same task record and saved session. Task commands do not grant permission for an outside action. Signing in to a website and approving a payment still happen in the Nod app.

## Statuses

| Status            | Meaning                                                              |
| ----------------- | -------------------------------------------------------------------- |
| **Queued**        | The task is waiting for its session to run.                          |
| **Failed**        | The run failed. Reply to its message to continue.                    |
| **Working**       | Nod is on it right now.                                              |
| **Needs you**     | Nod asked you a question or needs an approval. Reply to its message. |
| **Waiting**       | Nod is waiting on someone else.                                      |
| **Checking back** | Nod has a check planned and resumes the task at that time.           |
| **Done**          | Finished, with the result on the card.                               |
| **Stopped**       | Closed before it finished.                                           |

```mermaid
stateDiagram-v2
  direction LR
  state "Needs you" as needs
  state "Checking back" as checking
  [*] --> Working
  Working --> needs: question, failure or stop
  needs --> Working: you reply
  Working --> Waiting: waits on someone
  Working --> checking: check planned
  checking --> Working: check runs
  Working --> Done
  needs --> Stopped: you move on
```

A question stays **Needs you** until you reply to it or continue its session. An unrelated chat message does not answer it. Select a failed task's title to open its details, **Open chat** and **Stop this task**. A task whose run finishes without sending anything shows **Done** with **Finished without a result**. A task that is interrupted without a plan or a result shows **Needs you** with a note to reply to continue. A task that fails, including one Nod started on its own, says so in chat with the task's name and what stopped it. When a task reaches its spending check-in, it shows **Needs you** with the check-in question. A stopped task shows **Stopped**. Reply to the task to continue the same saved session. While a task works on your reply, the chat shows that Nod is working. In the web and desktop apps, when Main hands your message to a task, the bottom of Main shows the task's title and current step while it works.

In the web and desktop apps, a message in **Main** never answers a question or approval that a task's chat is waiting on. Answer it in that task's chat. With Telegram topics on, a message in General or the Main topic answers only the latest message Nod sent there, so answer a task's approval in its topic. Otherwise, in Telegram and WhatsApp, if you ask a question in the main chat after a task's yes/no approval without replying directly, Nod closes that approval without running its action. The task remains open with a message that says its current work stopped. Reply to that message to continue what is unfinished.

If you pause or delete a schedule directly while a task is waiting for approval to change that schedule, the old confirmation expires. The task stays open and shows a new message you can reply to if it has more work to do.

## Task status and permission

A card is a view of the work. It does not grant permission. A planned check resumes the task's own session with the same permission as the task. **Schedule task** creates an ordinary [schedule](/use/schedules/). Every outside action still goes through the [trust check](/trust/approvals/).

To change a task, tell Nod in [chat](/use/chat/).

## Related resources

- [Chat with Nod](/use/chat/)
- [Schedules and background work](/use/schedules/)
- [Approvals and the trust check](/trust/approvals/)
