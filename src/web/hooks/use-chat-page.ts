import { useEffect, useRef, useState } from 'react';
import type { AppState, MessageHistoryPage } from '../../shared/contracts';
import { api, errorMessage } from '../lib/api';

const loadedPages = new Map<string, MessageHistoryPage>();

export function useChatPage(threadId: string, task: string, version: string) {
  const key = `${threadId}:${task}`;
  const [loaded, setLoaded] = useState<{ key: string; page: MessageHistoryPage }>();
  const [failure, setFailure] = useState('');
  const [attempt, setAttempt] = useState(0);
  const request = useRef(0);
  useEffect(() => {
    const current = ++request.current;
    void api<MessageHistoryPage>(`/api/messages?${new URLSearchParams({ threadId, task })}`)
      .then((page) => {
        if (request.current !== current) return;
        loadedPages.set(key, page);
        setLoaded({ key, page });
        setFailure('');
      })
      .catch((cause) => {
        if (request.current === current) setFailure(errorMessage(cause));
      });
  }, [key, version, attempt]);
  return {
    page: loaded?.key === key ? loaded.page : (loadedPages.get(key) ?? null),
    failure,
    retry: () => setAttempt((value) => value + 1),
  };
}

export function useMainMessages(state: AppState | null) {
  const [older, setOlder] = useState<{ threadId: string; page: MessageHistoryPage }>();
  const messages = state?.messages.filter((message) => !message.taskId) ?? [];
  const threadId = state?.threadId;
  const missing = Boolean(state?.hasEarlierMessages && !messages.length);
  useEffect(() => {
    if (!threadId || !missing) return;
    const controller = new AbortController();
    void api<MessageHistoryPage>(
      `/api/messages?${new URLSearchParams({ threadId, task: 'main' })}`,
      { signal: controller.signal },
    )
      .then((page) => setOlder({ threadId, page }))
      .catch(() => {});
    return () => controller.abort();
  }, [threadId, missing]);
  if (!missing || older?.threadId !== threadId)
    return { messages, hasEarlierMessages: state?.hasEarlierMessages };
  return { messages: older!.page.messages, hasEarlierMessages: older!.page.hasMore };
}
