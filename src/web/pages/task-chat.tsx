import { useEffect, useMemo, useRef, useState } from 'react';
import type { AppState, Message, Task } from '../../shared/contracts';
import type { ModelSelection } from '../../shared/models';
import { NewChatModel, TaskChatModel } from '../components/chat-model';
import { useChatPage } from '../hooks/use-chat-page';
import { streamsForChat, type ActiveStream } from '../lib/streams';
import { Button, Notice } from '../ui/ui';
import { Chat } from './chat';
import { TaskCard } from './tasks';
import '../components/chat-list.css';

interface TaskChatProps {
  ownerId: string;
  state: AppState;
  streams: Record<string, ActiveStream>;
  connected?: boolean;
  refresh(): Promise<void>;
  visible: boolean;
  covered?: boolean;
  toolbarActions?: HTMLElement | null;
  onFeedback?(): void;
  requestedMessage?: { id: string; text: string };
  onRequestHandled?(id: string): void;
}

const noMessages: Message[] = [];
const closed = (task: Task) => task.status === 'done' || task.status === 'cancelled';

function scopedState(state: AppState, change: Partial<AppState>): AppState {
  return {
    ...state,
    messages: noMessages,
    turns: [],
    hasEarlierMessages: false,
    hiddenMessageCount: 0,
    hiddenMessageIds: [],
    chatClearedAt: undefined,
    chatRecovery: undefined,
    planningTasks: false,
    tasks: [],
    bots: [],
    ...change,
  };
}

const ownMessage = ({ work: _work, ...message }: Message): Message =>
  message.replyTo?.isQuote ? message : { ...message, replyTo: undefined };

export function TaskChat({
  task,
  focusMessageId,
  browserLink = false,
  onRead,
  ...props
}: TaskChatProps & {
  task: Task;
  focusMessageId?: string;
  browserLink?: boolean;
  onRead(taskId: string): void;
}) {
  const { state, visible, covered = false } = props;
  const turns = state.turns.map((turn) => `${turn.id}${turn.status}`).join();
  const latestMessage = state.messages.findLast((message) => message.taskId === task.id)?.id;
  const { page, failure, retry } = useChatPage(
    state.threadId,
    task.id,
    `${turns}:${task.status}:${task.updatedAt}:${latestMessage ?? ''}`,
  );
  const latest = page?.messages.at(-1)?.id;
  const read = useRef(onRead);
  read.current = onRead;
  useEffect(() => {
    const seen = () => {
      if (visible && !covered && latest && task.unread && document.hasFocus())
        read.current(task.id);
    };
    seen();
    window.addEventListener('focus', seen);
    return () => window.removeEventListener('focus', seen);
  }, [visible, covered, latest, task.id, task.unread]);
  const scoped = useMemo<AppState>(() => {
    const turnIds = new Set(page?.messages.map((message) => message.turnId));
    return scopedState(state, {
      messages: page?.messages.map(ownMessage) ?? noMessages,
      turns: state.turns.filter((turn) => turnIds.has(turn.id)),
      hasEarlierMessages: page?.hasMore ?? false,
      verificationRequests: state.verificationRequests?.filter((request) =>
        turnIds.has(request.turnId),
      ),
      activity: state.activity
        ?.filter((item) => item.taskId === task.id)
        .map((item) => ({ ...item, background: undefined, taskId: null })),
    });
  }, [state, page, task.id]);
  const chatStreams = useMemo(() => streamsForChat(props.streams, null, task.id), [props.streams]);
  return (
    <>
      {!page && failure && (
        <div className="initial-loading">
          <Notice>{failure}</Notice>
          <Button variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      )}
      {(page || !failure) && (
        <Chat
          {...props}
          state={scoped}
          streams={chatStreams}
          readUnavailable
          initialFocusMessageId={focusMessageId}
          scope={{
            taskId: task.id,
            running: !closed(task),
            loading: !page,
            header: (
              <div className="chat-task-header">
                <TaskCard task={task} />
                <TaskChatModel task={task} />
                {browserLink && (
                  <a
                    href={`/browser?task=${encodeURIComponent(task.id)}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Open the live browser
                  </a>
                )}
              </div>
            ),
          }}
        />
      )}
    </>
  );
}

export function NewTaskChat({
  onStarted,
  ...props
}: TaskChatProps & { onStarted(taskId: string): void }) {
  const [model, setModel] = useState<ModelSelection | null>(null);
  const scoped = useMemo(
    () => scopedState(props.state, { activity: [], verificationRequests: [] }),
    [props.state],
  );
  return (
    <Chat
      {...props}
      state={scoped}
      streams={{}}
      readUnavailable
      scope={{
        fresh: true,
        model,
        onStarted,
        header: <NewChatModel value={model} onChange={setModel} />,
      }}
    />
  );
}
