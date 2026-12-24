import { plainText } from '../shared/plain-text';
import { lazy, Suspense, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from './ui/common-icons';
import { ChatTop, BotNav, PanelProvider, NewBotDialog, Toasts, newBot } from './components/bots';
import { RoomDialogHost } from './components/bot-room-host';
import {
  ChatBots,
  chatUnread,
  readChatCursors,
  botIdOf,
  botPath,
  writeChatCursor,
} from './lib/bots';
import { roomBots } from './lib/bot-rooms';
import { streamsForChat } from './lib/streams';
import type { useAppState } from './hooks/use-app-state';
import type { Artifact } from '../shared/contracts';
import { useChatUnread } from './hooks/use-chat-unread';
import { usePageData } from './hooks/use-page-data';
import { Button, Notice } from './ui/ui';
import { ChatSkeleton } from './components/startup';
import { useMainMessages } from './hooks/use-chat-page';
import { Sidebar } from './components/sidebar';
import { PageHeader, pagesWithOwnHeader } from './components/page-title';
import { useSleepNotice } from './components/sleep-notice';
import { navigate, replaceNavigation, sidebarItems } from './lib/navigation';
import { preparedWorkId } from '../shared/app-links';
import { parseClayAvatar } from '../shared/clay-avatar';
import { readUiPreference, writeUiPreference } from './lib/ui-preferences';
import type { AccountPreferences, SessionResponse } from '../shared/account';
import type { AccountControls } from './components/account-menu';
import { resolveBrowserRegion, setDateFormat } from './lib/date-format';
import { useBrowserTimeZone } from './hooks/use-browser-time-zone';
import { subscribeDesktopFocusMessage } from './lib/desktop';
import './components/chat-list.css';

const Chat = lazy(() => import('./pages/chat').then((m) => ({ default: m.Chat })));
const BotChat = lazy(() => import('./pages/bot-chat').then((m) => ({ default: m.BotChat })));
const ChatList = lazy(() =>
  import('./components/chat-list').then((m) => ({ default: m.ChatList })),
);
const ChatListToggle = lazy(() =>
  import('./components/chat-list').then((m) => ({ default: m.ChatListToggle })),
);
const TaskChat = lazy(() => import('./pages/task-chat').then((m) => ({ default: m.TaskChat })));
const NewTaskChat = lazy(() =>
  import('./pages/task-chat').then((m) => ({ default: m.NewTaskChat })),
);
const Jobs = lazy(() => import('./pages/jobs').then((m) => ({ default: m.Jobs })));
const Apps = lazy(() => import('./pages/apps').then((m) => ({ default: m.Apps })));
const Channels = lazy(() => import('./pages/channels').then((m) => ({ default: m.Channels })));
const Artifacts = lazy(() => import('./pages/artifacts').then((m) => ({ default: m.Artifacts })));
const Scheduled = lazy(() => import('./pages/tasks').then((m) => ({ default: m.Scheduled })));
const PreparedWork = lazy(() =>
  import('./pages/prepared').then((m) => ({ default: m.PreparedWork })),
);
const MeetNods = lazy(() => import('./components/meet-nods'));

function useSavedDateFormat() {
  const { data } = usePageData<AccountPreferences>('/api/preferences');
  useEffect(() => {
    if (!data) return;
    let cancel = () => {};
    const update = () => {
      cancel();
      setDateFormat(data);
      const lookup = resolveBrowserRegion();
      const resolve = () => {
        if (lookup.next().done) setDateFormat(data);
        else schedule();
      };
      function schedule() {
        if (typeof window.requestIdleCallback === 'function') {
          const handle = window.requestIdleCallback(resolve, { timeout: 1000 });
          cancel = () => window.cancelIdleCallback(handle);
        } else {
          const handle = window.setTimeout(resolve, 0);
          cancel = () => window.clearTimeout(handle);
        }
      }
      schedule();
    };
    update();
    window.addEventListener('focus', update);
    window.addEventListener('languagechange', update);
    return () => {
      cancel();
      window.removeEventListener('focus', update);
      window.removeEventListener('languagechange', update);
    };
  }, [data]);
}

export type WorkspaceProps = {
  path: string;
  session: SessionResponse;
  account: AccountControls;
  onFeedback(): void;
  onDismissFeedbackDiscovery?(): void;
  initialFocusMessageId?: string;
  onFocusMessageHandled(): void;
  settings: ReactNode;
  covered?: boolean;
  onReturnToMemory?(): void;
};

export default function WorkspaceView({
  appState,
  path,
  session,
  account,
  onFeedback,
  onDismissFeedbackDiscovery,
  initialFocusMessageId,
  onFocusMessageHandled,
  settings,
  covered = false,
  onReturnToMemory,
}: WorkspaceProps & { appState: ReturnType<typeof useAppState> }) {
  const { state, streams, error, connected, refresh, resetConversation, persistBotStreams } =
    appState;
  const unread = useChatUnread(session.user!.id, state);
  useSleepNotice(Boolean(state?.sleepNotice));
  useSavedDateFormat();
  useBrowserTimeZone();
  const [panelHidden, setPanelHidden] = useState(
    () => readUiPreference('nod.side-panel') === 'hidden',
  );
  const [chatsShown, setChatsShown] = useState(() => readUiPreference('nod.chat-list') === 'shown');
  const [mainTools, setMainTools] = useState<HTMLDivElement | null>(null);
  const [chatVisited, setChatVisited] = useState(path === '/');
  const [pendingMessageFocus, setPendingMessageFocus] = useState<{
    messageId: string;
    taskId?: string;
    source?: string;
  }>();
  const [firstMessage] = useState(initialFocusMessageId);
  const [botFocus, setBotFocus] = useState<{ botId: string; messageId: string }>();
  useEffect(() => {
    if (botFocus && path !== botPath(botFocus.botId)) setBotFocus(undefined);
  }, [path]);
  useEffect(() => {
    if (initialFocusMessageId) onFocusMessageHandled();
  }, [initialFocusMessageId]);
  const [notificationTarget, setNotificationTarget] = useState<{
    threadId: string;
    messageId: string;
    botId?: string;
  } | null>();
  const [chatRequests, setChatRequests] = useState<
    Array<{ id: string; text: string; botId?: string; newChat?: boolean }>
  >([]);
  const ownerId = session.user!.id;
  const openBotId = botIdOf(path);
  const [chatCursors, setChatCursors] = useState<Record<string, string>>(() =>
    readChatCursors(ownerId),
  );
  const bots = state?.bots ?? [];
  const openBot = bots.find((bot) => bot.id === openBotId);
  const chatBots = useMemo(
    () => (openBot?.room ? roomBots(openBot) : bots.filter((bot) => !bot.room)),
    [state?.bots, openBotId],
  );
  const shownBot = useRef<string | undefined>(undefined);
  if (openBot) shownBot.current = openBot.id;
  const botRemoved = Boolean(state && openBotId && !openBot && shownBot.current === openBotId);
  useEffect(() => {
    if (botRemoved && !covered) replaceNavigation('/');
  }, [botRemoved, covered]);
  const chatTone = openBot ? parseClayAvatar(openBot.avatar)?.color : undefined;
  useEffect(() => {
    const changed = () => void refresh();
    window.addEventListener('nod:bots-changed', changed);
    return () => window.removeEventListener('nod:bots-changed', changed);
  }, [refresh]);
  const mainStreams = useMemo(() => streamsForChat(streams, null), [streams]);
  const [taskChat, setTaskChat] = useState<{ id?: string; fresh?: true; focus?: string }>({});
  const openTask = state?.tasks?.find((task) => task.id === taskChat.id);
  const showMain = !openTask && !taskChat.fresh;
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ taskId?: unknown; messageId?: unknown }>).detail;
      if (typeof detail?.taskId !== 'string') return;
      setTaskChat({
        id: detail.taskId,
        ...(typeof detail.messageId === 'string' ? { focus: detail.messageId } : {}),
      });
      navigate('/');
    };
    window.addEventListener('nod:open-chat', open);
    return () => window.removeEventListener('nod:open-chat', open);
  }, []);
  const main = useMainMessages(state);
  useEffect(() => {
    if (path === '/pages') replaceNavigation('/artifacts');
  }, [path]);
  const mainState = useMemo(
    () =>
      state && {
        ...state,
        messages: main.messages,
        hasEarlierMessages: main.hasEarlierMessages,
        turns: state.turns.filter((turn) => !turn.botId),
        tasks: state.tasks
          ?.filter((task) => !task.botId || task.delegation)
          .map((task) =>
            task.delegation ? { ...task, messageId: task.delegation.messageId } : task,
          ),
        verificationRequests: state.verificationRequests?.filter((request) => !request.botId),
        activity: state.activity?.filter(
          (item) =>
            !item.botId || state.tasks?.some((task) => task.delegation && task.id === item.taskId),
        ),
      },
    [state],
  );
  const lastMain = main.messages.findLast((message) => message.text.trim());
  const nodLine = useMemo(
    () => (lastMain ? `${lastMain.role === 'user' ? 'You: ' : ''}${plainText(lastMain.text)}` : ''),
    [lastMain?.role, lastMain?.text],
  );
  const nodWorking = Boolean(
    connected && state?.activity?.some((item) => !item.background && !item.botId),
  );
  const [introClosed, setIntroClosed] = useState(false);
  const [attachmentRequests, setAttachmentRequests] = useState<
    Array<{ id: string; artifact: Artifact; botId?: string }>
  >([]);
  const attachInChat = (artifact: Artifact, botId?: string) => {
    setAttachmentRequests((current) => [...current, { id: crypto.randomUUID(), artifact, botId }]);
    if (!botId) setTaskChat({});
    navigate(botId ? botPath(botId) : '/');
  };
  const handleAttachmentRequest = (id: string) =>
    setAttachmentRequests((current) => current.filter((request) => request.id !== id));
  const askInChat = (text: string, botId?: string, newChat = false) => {
    setChatRequests((current) => [...current, { id: crypto.randomUUID(), text, botId, newChat }]);
    if (!botId) setTaskChat(newChat ? { fresh: true } : {});
    navigate(botId ? botPath(botId) : '/');
  };
  const handleRequest = (id: string) =>
    setChatRequests((current) => current.filter((request) => request.id !== id));
  useEffect(() => subscribeDesktopFocusMessage(setNotificationTarget), []);
  useEffect(() => {
    if (notificationTarget === undefined || (notificationTarget && !state)) return;
    setNotificationTarget(undefined);
    if (notificationTarget && notificationTarget.threadId !== state?.threadId) return;
    const botId = notificationTarget?.botId;
    if (botId) {
      setBotFocus({ botId, messageId: notificationTarget.messageId });
      return navigate(botPath(botId));
    }
    navigate('/');
    if (notificationTarget)
      window.setTimeout(() =>
        window.dispatchEvent(
          new CustomEvent('nod:focus-message', {
            detail: { messageId: notificationTarget.messageId },
          }),
        ),
      );
  }, [notificationTarget, state]);
  useEffect(() => {
    const focusMessage = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          messageId?: unknown;
          taskId?: unknown;
          botId?: unknown;
          source?: unknown;
        }>
      ).detail;
      if (typeof detail?.messageId !== 'string') return;
      if (typeof detail.botId === 'string') {
        setBotFocus({ botId: detail.botId, messageId: detail.messageId });
        return navigate(botPath(detail.botId));
      }
      setTaskChat({});
      if (!mainTools)
        setPendingMessageFocus({
          messageId: detail.messageId,
          taskId: typeof detail.taskId === 'string' ? detail.taskId : undefined,
          source: detail.source === 'memory' ? 'memory' : undefined,
        });
      navigate('/');
    };
    window.addEventListener('nod:focus-message', focusMessage);
    return () => window.removeEventListener('nod:focus-message', focusMessage);
  }, [mainTools]);
  useEffect(() => {
    if (path !== '/' || !mainTools) return;
    setChatVisited(true);
    if (pendingMessageFocus) {
      setPendingMessageFocus(undefined);
      window.dispatchEvent(new CustomEvent('nod:focus-message', { detail: pendingMessageFocus }));
    } else if (!chatVisited && !firstMessage) {
      const target = document.activeElement;
      if (target === document.body || target?.id === 'workspace' || target?.closest('.bot-nav')) {
        window.dispatchEvent(new Event('nod:focus-composer'));
      }
    }
  }, [path, mainTools, chatVisited, pendingMessageFocus, firstMessage]);
  const hasMessages = state ? state.messages.length > 0 : null;
  useEffect(() => {
    if (hasMessages !== null)
      writeUiPreference('nod.chat-layout', hasMessages ? 'conversation' : 'welcome');
  }, [hasMessages]);
  const [entering, setEntering] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setEntering(false), 600);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    writeUiPreference('nod.side-panel', panelHidden ? 'hidden' : 'shown');
  }, [panelHidden]);
  useEffect(() => {
    writeUiPreference('nod.chat-list', chatsShown ? 'shown' : 'hidden');
  }, [chatsShown]);
  const unreadChats =
    state?.tasks?.filter(
      (task) => !task.archivedAt && !task.botId && Boolean(unread.taskCounts[task.id]),
    ).length ?? 0;
  const shell = useRef<HTMLDivElement>(null);
  const chatProps = {
    ownerId,
    streams,
    connected,
    refresh,
    visible: path === '/',
    covered,
    toolbarActions: path === '/' ? mainTools : null,
    onFeedback,
  };
  function toggleSidebar() {
    setPanelHidden((value) => !value);
  }
  return (
    <div
      ref={shell}
      data-tone={chatTone}
      className={`app-shell${entering ? ' shell-entering' : ''}`}
    >
      <PanelProvider
        path={path}
        bot={path === '/' ? undefined : openBot}
        available={path === '/' || Boolean(openBot)}
        ready={Boolean(state)}
        threadId={state?.threadId}
        tasks={state?.tasks ?? []}
        activity={connected ? (state?.activity ?? []) : []}
        onAsk={(text) => askInChat(text, path === '/' ? undefined : openBot?.id)}
      >
        <a href="#workspace" className="skip-link">
          Skip to content
        </a>
        <Sidebar
          nav={
            <BotNav
              bots={bots}
              activity={state?.activity}
              activeId={openBotId}
              mainActive={path === '/'}
              nodLine={nodLine}
              nodWorking={nodWorking}
              nodUnread={path !== '/' && (unread.count > 0 || unread.pending)}
              path={path}
              unread={(bot) => chatUnread(bot, chatCursors)}
              onNavigate={(next) => {
                if (next === '/') setTaskChat({});
                navigate(next);
              }}
              onSettings={(trigger) => account.onSettings('General', trigger)}
              onToggle={toggleSidebar}
              rail={panelHidden}
            />
          }
          panelHidden={panelHidden}
          onToggle={toggleSidebar}
          onNavigate={navigate}
        />
        <ChatBots.Provider value={chatBots}>
          <div className="workspace-frame">
            <div className="workspace-body">
              <main id="workspace" className="main-workspace" tabIndex={-1}>
                {!pagesWithOwnHeader.has(path) && <PageHeader path={path} />}
                <Suspense fallback={<ChatSkeleton />}>
                  {(path === '/' || chatVisited) && (
                    <div className="chat-route chat-surface" hidden={path !== '/'}>
                      {state ? (
                        <div className="chat-split">
                          {chatsShown && (
                            <Suspense
                              fallback={
                                <nav id="chat-list" className="chat-list" aria-label="Chats" />
                              }
                            >
                              <ChatList
                                tasks={state.tasks ?? []}
                                chat={openTask?.id}
                                fresh={Boolean(taskChat.fresh)}
                                unread={unread.taskCounts}
                                onChat={(id) => setTaskChat(id ? { id } : {})}
                                onNewChat={() => setTaskChat({ fresh: true })}
                                refresh={refresh}
                              />
                            </Suspense>
                          )}
                          <div className="chat-pane">
                            <ChatTop
                              toolsRef={setMainTools}
                              lead={
                                <Suspense fallback={null}>
                                  <ChatListToggle
                                    shown={chatsShown}
                                    unread={unreadChats}
                                    aside={!showMain}
                                    onToggle={() => setChatsShown((value) => !value)}
                                    onMain={() => setTaskChat({})}
                                  />
                                </Suspense>
                              }
                            />
                            {!showMain && (
                              <div className="chat-main">
                                <Suspense fallback={<ChatSkeleton />}>
                                  {openTask ? (
                                    <TaskChat
                                      key={openTask.id}
                                      task={openTask}
                                      focusMessageId={taskChat.focus}
                                      browserLink={session.capabilities.developer}
                                      onRead={unread.markTaskRead}
                                      {...chatProps}
                                      state={state}
                                    />
                                  ) : (
                                    <NewTaskChat
                                      onStarted={(id) => setTaskChat({ id })}
                                      {...chatProps}
                                      state={state}
                                      requestedMessage={chatRequests.find(
                                        (request) => request.newChat,
                                      )}
                                      onRequestHandled={handleRequest}
                                    />
                                  )}
                                </Suspense>
                              </div>
                            )}
                            <div className="chat-main" hidden={!showMain}>
                              <Chat
                                turnTraces={session.capabilities.turnTraces === true}
                                onReset={
                                  session.capabilities.turnTraces === true
                                    ? (threadId) => resetConversation(threadId, true)
                                    : undefined
                                }
                                ownerId={ownerId}
                                state={mainState!}
                                streams={mainStreams}
                                connected={connected}
                                refresh={refresh}
                                initialFocusMessageId={firstMessage}
                                onReturnToMemory={onReturnToMemory}
                                toolbarActions={path === '/' && showMain ? mainTools : null}
                                visible={path === '/' && showMain}
                                covered={covered}
                                readCursor={unread.cursor}
                                readUnavailable={unread.unavailable}
                                onReadLatest={unread.markRead}
                                onFeedback={onFeedback}
                                onDismissFeedbackDiscovery={onDismissFeedbackDiscovery}
                                requestedMessage={chatRequests.find(
                                  (request) => !request.botId && !request.newChat,
                                )}
                                onRequestHandled={handleRequest}
                                requestedAttachment={attachmentRequests.find(
                                  (request) => !request.botId,
                                )}
                                onAttachmentHandled={handleAttachmentRequest}
                              />
                            </div>
                          </div>
                        </div>
                      ) : error ? (
                        <div className="initial-loading">
                          <Notice>{error}</Notice>
                          <Button variant="outline" onClick={() => void refresh()}>
                            Try again
                          </Button>
                        </div>
                      ) : (
                        <ChatSkeleton />
                      )}
                    </div>
                  )}
                </Suspense>
                <Suspense fallback={<ChatSkeleton />}>
                  {openBot && state && (
                    <BotChat
                      key={openBot.id}
                      bot={openBot}
                      focusMessageId={
                        botFocus?.botId === openBot.id ? botFocus.messageId : undefined
                      }
                      onReturnToMemory={onReturnToMemory}
                      ownerId={ownerId}
                      state={state}
                      streams={streams}
                      onMessagesLoaded={(messages, settledTurnIds) =>
                        persistBotStreams(openBot.id, messages, settledTurnIds)
                      }
                      connected={connected}
                      refresh={refresh}
                      visible
                      covered={covered}
                      onNavigate={navigate}
                      onRead={(chatId, at) => setChatCursors(writeChatCursor(ownerId, chatId, at))}
                      onFeedback={onFeedback}
                      requestedMessage={chatRequests.find(
                        (request) => request.botId === openBot.id,
                      )}
                      onRequestHandled={handleRequest}
                      requestedAttachment={attachmentRequests.find(
                        (request) => request.botId === openBot.id,
                      )}
                      onAttachmentHandled={handleAttachmentRequest}
                    />
                  )}
                </Suspense>
                <Suspense fallback={null}>
                  {path === '/apps' && (
                    <Apps key={ownerId} configuration={state?.configuration} onAsk={askInChat} />
                  )}
                  {path === '/channels' && <Channels />}
                  {path === '/artifacts' && <Artifacts bots={bots} onAttach={attachInChat} />}
                  {path === '/tasks' && (
                    <Scheduled
                      onAsk={askInChat}
                      activity={connected ? state?.activity : undefined}
                    />
                  )}
                  {path === '/jobs' && (
                    <Jobs onAsk={(text, newChat) => askInChat(text, undefined, newChat)} />
                  )}
                  {preparedWorkId(path) && <PreparedWork key={path} id={preparedWorkId(path)!} />}
                  {settings}
                </Suspense>
                {!preparedWorkId(path) &&
                  !(openBotId && (openBot || !state || botRemoved)) &&
                  path !== '/pages' &&
                  !sidebarItems.some((item) => item.path === path) && (
                    <div className="empty-state">
                      <h1>This page isn’t here.</h1>
                      <Button variant="outline" onClick={() => navigate('/')}>
                        <ArrowLeft size={16} />
                        Back to chat
                      </Button>
                    </div>
                  )}
                {state && (error || !connected) && (
                  <div className="connection-notice">
                    <Notice kind={error ? 'error' : 'info'}>{error || 'Reconnecting…'}</Notice>
                  </div>
                )}
              </main>
            </div>
          </div>
        </ChatBots.Provider>
      </PanelProvider>
      <NewBotDialog bots={bots} onCreated={(bot) => navigate(botPath(bot.id))} />
      <RoomDialogHost bots={bots} onCreated={(room) => navigate(botPath(room.id))} />
      {state && !account.botsIntroSeen && !introClosed && (
        <Suspense fallback={null}>
          <MeetNods
            onDone={() => {
              setIntroClosed(true);
              void account.onBotsIntroSeen();
            }}
            onCreate={() => newBot('intro')}
          />
        </Suspense>
      )}
      <Toasts />
    </div>
  );
}
