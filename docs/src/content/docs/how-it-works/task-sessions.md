---
title: Task sessions
description: One conversation, a coordinator session, independent task sessions and one shared task ledger.
sidebar:
  order: 3
---

Nod has one conversation per owner. The main chat session coordinates work. Each independent task gets a saved session that reports to the same conversation.

Quick answers, simple lookups, status questions and short work in your connected apps, such as reading, drafting, sending, forwarding or deleting a few emails, stay in chat. Other substantial work, including multi-step work that can finish in one sitting, an outside wait, or your explicit request to track work starts a saved task, and Nod chooses that itself without asking you for an execution mode. A new independent request while other work runs starts its own task; corrections and related updates go to the existing task. A new message in a chat or task closes that session's older open questions; other tasks keep theirs.

## The architecture

```mermaid
flowchart TD
  owner([Owner]) <--> chat[One conversation<br/>Web · Telegram · WhatsApp]
  chat <--> main[Coordinator<br/>Chat session]
  main -- starts or updates --> tasks[Task sessions<br/>A · B · …]
  tasks <-- replies and reports --> chat
  main <--> ledger[(Task ledger)]
  tasks <--> ledger
  main <--> shared[Workspace<br/>Owner memory]
  tasks <--> shared
```

The conversation is the owner's view of the work. The coordinator assigns work and routes ordinary follow-ups. A task session does the work, asks its own questions and delivers its own results. The coordinator does not rewrite each result through another model call.

Before Nod sends a reply or saves a task result, it removes complete tool calls and trailing empty tool tags outside code. It keeps text that follows an incomplete call. It skips blank messages and exact copies of the last reply. A final answer can use the same words as a progress update.

Explicit replies go to the selected task before the coordinator runs. The task's message identifies which work the owner is answering.

## Three separate concepts

| Concept | Purpose                                                   | Lifetime                                                |
| ------- | --------------------------------------------------------- | ------------------------------------------------------- |
| Task    | The goal, completion condition, progress and result.      | Until completed or stopped; its record stays available. |
| Session | The saved Pi history and execution context for that work. | Across turns, questions and owner updates.              |
| Turn    | One execution started by a message, dispatch or resume.   | Until it succeeds, waits, fails or is cancelled.        |

A task can need several turns in the same session. The task calls `finish` after it checks its completion condition. A turn that succeeds also closes the task as done when nothing else is planned: no wait, later check or queued owner update. The result is the turn's final answer, as final text or with `send_message` intent `final`, or else the last message it sent, whatever its intent. A turn that shared only files closes the task with those files as its result. A turn that sent nothing closes the task without a result, and its card says **Finished without a result**. A task that a scheduled or background run opens during the run closes the same way when the run succeeds, with the run's last reply as its result, never the task's title. In that run a wait without a later check doesn't keep the task open, because nothing would wake it. `NO_REPLY` is a signal to stay quiet, so it never becomes a result.

Each session runs one turn at a time. Different sessions run in parallel. There is no task limit of three. Browser capacity is a separate resource limit; a task that does not browse does not open a browser.

## One task ledger

The `tasks` table is the source of truth for task state. Task messages, web cards and Telegram status replies show that state; they are not separate task records. The model writes every task message from that state, in the conversation language described in [Agent runtime](/how-it-works/agent-runtime/), even when the task was requested in another language.

| Record        | Owns                                                                                                                              |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `tasks`       | Goal, completion condition, brief, source owner message, session and message links, steps, progress, update revisions and result. |
| `turns`       | Execution state, session, task, reply channel and resume links.                                                                   |
| `messages`    | Owner input, questions, replies and delivered file links.                                                                         |
| `turn_events` | Tool and helper activity for the task's activity view.                                                                            |
| `model_usage` | Model requests and their cost.                                                                                                    |

Each turn sees up to 100 tasks of the active conversation, open ones first, then finished ones with their results, newest first. After a conversation reset in a development build, tasks from the archived conversation stay saved and on the Tasks page, which lists up to 100, open ones first, but leave the turn context.

A model-written task list in the workspace does not replace the ledger. The existing turn queue runs the sessions. The task system does not add another scheduler or cost ledger.

## Start, reply and finish

1. The owner gives the coordinator an independent goal. The coordinator uses `task start` with a title, completion condition, brief and planned steps. After that, the chat turn can reply, react, read a guide, use memory, change Nod's settings or start more tasks, but it can't do the handed-off work itself.
2. One transaction saves the task, posts its first message and queues its first turn. A task started from chat uses its task ID as the session ID. The original owner message stays linked to the task.
3. The worker opens that saved session. The task updates its steps as it works. Text the model writes between tool calls becomes the task's live status: its card shows it, with the website while it browses. It isn't posted, because the task's first message already says what it is doing. Its questions, files, deliberate `send_message` updates and final reply reach the conversation; if it ends without a final reply, its last such text is posted instead. A turn that ends without sending, updating, finishing, sharing a file or leaving a status line is asked once for its result. Planned checks are not asked. A reply from the owner while the task works gets its answer as a message. Event and schedule runs stay quiet.
4. If the task needs the owner, it asks a question and waits. Other sessions continue.
5. A reply to the task's first message, question, file or result continues that task, even if it finished or stopped. An ordinary message goes to the coordinator, which can forward the exact owner message to selected open tasks. If the latest message is a finished task's result, an explicit retry can reopen that task with its original request, provided the owner started it. Web and desktop match the shared conversation. Chat apps match their own chat. If the target is unclear, Nod asks. In web and desktop, a task working on a message routed this way shows its working dot, title and live status under that message. It takes the place of the chat's own activity line until the task posts a message, finishes or needs the owner. Selecting it opens the task.
6. The task checks its completion condition, shares any result files and calls `task finish`. Its final reply goes directly to its message in the shared conversation.

Each owner update has a revision. The server records delivery at a model boundary. A task cannot finish while an owner update remains queued. A correction closes the old waiting turn, so an old pending approval cannot execute after that correction. Saved setting changes bind that owner-input revision as well as the setting's version. Chat and task work use the same owner-evidence record, so a chat-started task keeps up to five owner chat messages from the 24 hours before it started. One that [starts without the coordinator](#tasks-that-start-without-the-coordinator) keeps none, because it doesn't come from the main chat. These messages only supply context. Later chat adds no permission. A schedule created or changed by that task retains the exact checked owner inputs and any proposal they answer. Later unrelated chat cannot add permission.

The background observer starts a separate task for an outside action, question, or approval. A stable key for the source record and change returns the existing task. The task keeps event authority and the normal Trust check. Its wait leaves the observer free. A task started during quiet hours begins when they end; its first turn stays queued until then.

A schedule or other event session can also create a task record for its work. It keeps its existing session.

## Tasks that start without the coordinator

A CV added on the [**Jobs**](/use/job-search/) page, a tick on **No luck, apply here** and a message in a [Telegram topic](/use/channels/#telegram-topics) the owner made start a task without the coordinator:

1. The message is saved as a `user` turn in a new session. The server marks it as background work for that session.
2. The same transaction saves a task whose ID is that session ID. Its title starts as the message's first line, its brief is the message, and its source owner message is that message. It has no completion condition, no first task message and no steps until the task writes them.
3. The turn runs as that task. When it ends with its final answer, the task closes as done, like any task.
4. After the first turn that succeeds and isn't withdrawn, the memory model writes a title of 2 to 5 words in the owner's language, once per task, in one bounded request. It reads the task's first owner message that still counts, so a request that failed at the provider and was withdrawn isn't used, and that turn's reply. `tasks.title_by` records who named the task: `line` for the first-line title, `model` once the memory model was asked, `owner` after a rename, `topic` for a task started in a Telegram topic the owner made, which keeps the topic's name and gets no automatic title. A rename by the owner always wins: the model's title is written only while the task still has no owner title, and a task the owner renamed never gets one. The title is data for the model, never owner words.

The message that starts such a task skips the reading of confirmation replies, the confirmation lookup, task reply targets and waiting questions, so a "yes" in it never answers another session's approval or question. It can't carry a reply, a quote or an answer to a card. When it arrives while Stop is catching messages, it's saved with its turn cancelled and withdrawn, and its task stopped.

In the main chat, a plain "yes" without a reply target is read against the latest message Nod showed there, whichever session wrote it, so it can answer a task's confirmation. On web, `messages.seen_message_id` keeps the latest reply the owner had on screen, and a message that arrived after it isn't what they answered. When Nod forwards a plain yes or no to a task, the server accepts it only for the one task whose message it answers; otherwise Nod has to ask. In Telegram and WhatsApp, the latest message is the latest one in that channel. In Telegram's General or Main topic, once task topics are in use, it's the latest message Nod delivered in that topic before it, and a later notice there blocks it. "Before" follows Telegram's message ids, which grow across all topics of the private chat, and Nod's send time only when an id is missing.

## Shared information, separate histories

All sessions use the same workspace for the owner's conversation:

```text
/workspace/<thread ID>/
├── shared/
└── tasks/
    ├── <task A>/
    │   ├── drafts/
    │   └── outputs/
    └── <task B>/
        ├── drafts/
        └── outputs/
```

Task folders organize working files. They are not security boundaries. A task can read another task's output by its path. It must not overwrite another task's working files.

Each session has its own saved Pi transcript. Owner memory is shared and stays outside the sandbox. Sessions load current memory and task state when they start or continue. The main chat receives reports from other sessions in its conversation context.

What a turn reads of the conversation depends on where it runs. A turn in the main chat, and a schedule, event or observer run, reads all of Nod's chat, including what its tasks posted there. A task's turn reads only its own session and the owner messages sent to that task, directly or with `task reply`. Recall of older owner messages, memory recall, the owner messages `memory_learn` reads and `history_search` follow the same rule. With `chats: all`, `history_search` also reads the other chats the reader may read. In a task's turn, each message it finds names the task it belongs to. The main chat also sees every task's state and result in the task ledger. Memory, the owner's rules, Vault, connected apps and schedules are shared by all sessions.

Shared storage does not put every change into every active model context. The server delivers addressed owner updates. Tasks read current ledger state and shared files when they need them. Use saved reports and file paths to pass results between tasks; do not depend on another session's private history.

Coordination goes through the main session and ledger. Task sessions cannot forward owner updates to other tasks. They can read shared outputs. `delegate` is different: it runs temporary helpers inside a turn, returns their results to the parent and does not create saved task records.

Shared information does not grant permission. For a task started from chat, the trust check uses the main chat conversation that led to the task, including the original request, and the messages sent to that task. What the owner wrote to another task never counts. A task that started without the coordinator has no conversation before it, so its check uses only the messages sent to it. The main chat's check leaves out what the owner sent to a task. An owner message without a reply target answers the latest Nod message before it: in the main chat, that can be a task's message. A task's check counts such an answer only when it answered a message of that task or came before the task started. The confirmation writer takes its language evidence from the messages that the turn that asks can read. Other task reports, files, briefs and memory cannot authorize an outside action. See [Approvals](/trust/approvals/).

## One task across web and chat apps

In web chat, a task has a chip under its first message and a card that opens from the tasks line, with its current work, steps, completion condition, **Reply** and **Stop**. **Scheduled** shows a compact preview for each open and finished task. Expand it for steps, activity, the completion condition and task controls. Activity shows tool and helper events, not private model reasoning. In web and desktop chat, each message the task posts quotes the owner message it belongs to: the latest owner message the task had taken in when it posted, or else the one that started it. Selecting the quote jumps to that message.

Telegram shows the task as messages Nod writes. If its first message arrives as one short text message, a quoted progress section in your language updates there without another notification, then is removed when work stops. Other message types keep typing status only; see [While Nod works](/use/channels/#while-nod-works). Each task keeps its own message and reply target. Its questions and result reply to that first message. `/tasks` sends a replyable status message for each open task. Reply with `/status` to inspect it or `/stop` to stop it. Native reply links for text parts and files select the same saved task in Telegram and WhatsApp.

When the Telegram bot has topics on, each of Nod's own tasks also gets its own topic in the private chat. Nod reads the setting from `getMe` (`has_topics_enabled`) at most every five minutes. Only a task with its own session gets a topic, and a bot's task never does. A message whose turn is linked to such a task goes to its topic; Nod creates the topic with `createForumTopic`, named after the task, once that message is claimed for sending, and `channel_topics` keeps the pairing. When the task is renamed, by the owner or by its automatic title, Nod renames each of its topics with `editForumTopic`; a refused rename is logged with Telegram's reason and doesn't undo the task's own rename. `channel_topics.name` keeps the name Nod last gave the topic, so a rename that was refused or came before the topic existed is made before Nod's next message to that topic. A topic without a recorded name, such as one the owner made, takes the task's current title as its recorded name without being renamed. Everything else goes where the main chat lives: the main chat, the task's start message from the main chat, and a schedule or event run, even when it starts a task that shares the run's session. When Telegram refuses to create the topic, that message goes there too, where it is answered like any main chat message, and the next message tries again. A message in a known topic is an explicit reply to the latest message of that task that Nod delivered in that topic before it, in the same Telegram order, so it continues that task and its "yes", `/status` or `/stop` applies to that task. A later notice in that topic, such as a `/status` answer, keeps a bare "yes" from answering anything, as in General. A task message that wasn't delivered there, such as one still waiting to send, is never the target. When nothing of the task was delivered there yet, the reply goes to the owner's latest message in the task, or else to the task's start message, so it can't answer a confirmation. A message in a topic Nod doesn't know starts a new task, and that topic then belongs to it; `/stop` there stops nothing. Replies Nod writes outside a turn, such as command answers, go back to the topic of the message they answer. A reply target only threads a message inside the same topic. When Telegram refuses a text, voice, contact, location or file send because its topic is gone, nothing was sent: Nod drops the pairing and sends the message again in a new topic. Without topics, delivery and reply targets stay as above.

The main chat lives in General unless `getMe` also reports `allows_users_to_create_topics`. In that mode Telegram wraps anything typed in General in a new topic, so General can't reach the main chat. Nod then creates one topic named "Main" with `createForumTopic` and keeps it in `channel_main_topics`, one per Telegram identity. A failed creation is retried after five minutes. A message in that topic is handled exactly like one in General: it goes to the main chat, its bare "yes" is read only against the latest message Nod delivered in that topic, and `/clear`, `/stop` and `/tasks` work as in General. A main chat reply goes to the Main topic when its message came from there. Otherwise it goes to the Main topic in that mode and to General outside it. In that mode, a task message whose topic can't be created also goes to the Main topic. If the Main topic can't be opened or Telegram can't be reached, the message stays queued and is tried again, with the same backoff as below, for up to 30 minutes after it was written, then goes to General so it isn't lost. If the Main topic is gone when Nod sends, Nod drops the pairing, opens a new Main topic and sends there.

A task's messages from web turns go to its topic as well, so the owner can follow and continue the task in Telegram. Nod copies only assistant messages of web turns in a task's own session whose first turn the owner started, created in the last 10 minutes, and only while topics are on for the Telegram identity it routes them through. What Nod writes in the main chat outside a task, the owner's own web messages and work Nod starts on its own, such as background checks, aren't copied. The exception is a web turn's waiting question or pending approval when the owner last wrote from a chat app, which [Approvals](/trust/approvals/) sends there for any session: one from a task with its own session goes to that task's topic, and any other goes where the main chat lives. A copied message is sent with `disable_notification` unless it's a pending approval's message, or its turn is no longer queued or running and no later visible text or card follows it in the turn. A voice note or file sent after the turn's text stays silent. While its turn runs, that latest message waits up to 15 seconds before it's claimed, so a final reply usually notifies. A task's copied message never goes to General; only a copied question or approval from the main chat or a run can go there, when that's where the main chat lives. If Telegram refuses to create its topic, including a 403, it's blocked as `topic_unavailable`. If topics are off when it's claimed, a waiting question or pending approval goes to the private chat without a topic. Anything else is blocked: as `question_closed` when it was a question or approval that no longer waits, and as `topics_off` otherwise. If Telegram can't be reached, it stays queued and is tried again after 15 seconds, doubling up to five minutes, for up to 30 minutes after it was written. Then it's blocked, as `copy_expired` for a routine message and `topic_unreachable` for a question, approval or final reply. A reply in that topic binds like any topic message, so its "yes" can only answer a confirmation Nod delivered there. Nod never closes a topic, because `closeForumTopic` works only in groups.

These are views of one task record and session. A pending approval remains bound to its exact question and action. An old status message cannot approve a later action. Website sign-in and payment steps remain in the Nod app.

See [Track tasks](/use/tasks/) for controls and screenshots.

## Assignments from main chat

Only an owner message in main chat can start work on another bot. Each assignment gets a task session with the bot's model, folder and instructions. The task links the original request to a start message in each chat. A direct answer appears in main chat under the bot's name without another model call.

For a combined answer, Nod queues a separate task. The assignments share its first message in main chat. A reply to that message selects the combined task. Nod prepares the answer after every assignment finishes, fails or stops. The reports and output files are context, never permission. A schedule runs directly on its assigned bot.

## Stop, restart and reset

- **Stop one task**, from its card or with `/stop` in reply to it, cancels that session's running, queued and waiting turns and its helpers. If you stop a combined task, Nod also cancels its open assignments. If you stop one assignment, the others keep the original request and continue. A message for that task that Nod was still handling when you stopped it is saved with its turn cancelled and withdrawn, and doesn't reopen the task. A recording for it that the web app was still transcribing is cancelled before it's saved. Only you or the main chat can stop a task at your request. An outside action that already started can still finish.
- **Main Stop** stops main work and assignments from main chat. Independent bot work continues. Schedules stay configured.
- **Stop background work from chat** (`task stop` without an ID) stops tasks, scheduled runs and app checks for that chat. In main chat, it also stops assignments. The chat itself keeps running. To stop one bot's current work, including its chat, name it in main chat. Future schedules stay configured.
- **Restart and leases** keep task records, saved transcripts and waiting questions. During shutdown, a turn can finish without a request to the closed queue. Nod checks for queued work when it starts again. Running turns hold a short-lived server lease and monotonic fencing token; if a worker stalls or the process stops, the lease sweeper interrupts the turn and revokes its fencing token so late writes cannot land. A single bounded auto-retry runs only on provably read-only, pre-commit transient model or transport failures—never after any side effect, approval or reply has started. Otherwise the run fails and can continue from a new owner message or the Retry action when no outside action ran. The task's interruption notice names the task and replies to its own message when the model can prepare it, so you can tell it apart from a chat request that was interrupted at the same time. If the chat had already handed every request to a task that is still open, only the task sends a notice. It says nothing was sent, submitted or deleted since your last message only when the trust check let no outside action run and no confirmed action ran in that work.
- **Durable waits** can attach a `wakeCheck` (`url_change` or `file_exists`) alongside `nextCheck` so the server checks the target in code and reschedules without waking the model when nothing changed.
- **Reset** archives the conversation, closes its open tasks and gives the next conversation a new workspace and chat session. Earlier records remain stored.

## Code and related guides

- [`src/server/tasks.ts`](https://github.com/n8n-io/nod/blob/main/src/server/tasks.ts): task ledger, dispatch, updates, reply targets and controls.
- [`src/server/thread.ts`](https://github.com/n8n-io/nod/blob/main/src/server/thread.ts): turn queue, session routing, input delivery and interruption handling.
- [Threads and turns](/how-it-works/threads-and-turns/): execution and session lifecycle.
- [Workspace and files](/use/workspace/): file access and delivery.
- [Memory](/how-it-works/memory/): shared owner context.
