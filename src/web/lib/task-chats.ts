import type { ReactNode } from 'react';
import type { Message } from '../../shared/contracts';
import type { ModelSelection } from '../../shared/models';

export interface ChatScope {
  taskId?: string;
  fresh?: boolean;
  running?: boolean;
  loading?: boolean;
  model?: ModelSelection | null;
  header?: ReactNode;
  onStarted?(taskId: string): void;
}

export const draftScope = (scope?: ChatScope) =>
  scope?.taskId ? `.${scope.taskId}` : scope?.fresh ? '.new' : '';

export function openTaskChat(taskId: string, messageId?: string) {
  window.dispatchEvent(
    new CustomEvent('nod:open-chat', { detail: { taskId, ...(messageId ? { messageId } : {}) } }),
  );
}

export function placeInChat<Reply extends NonNullable<Message['replyTo']>>(
  scope: ChatScope,
  text: string,
  reply: Reply | null | undefined,
  messages: Message[],
): { reply?: Reply | null; error?: string } {
  if (text.trim().toLowerCase() === '/clear')
    return {
      error: 'Send /clear in Main. It starts a fresh main chat; task chats keep their history.',
    };
  if (!scope.taskId || reply) return { reply };
  const target = messages.findLast((message) => message.role === 'assistant') ?? messages.at(-1);
  return target
    ? { reply: { id: target.id, role: target.role, text: target.text } as Reply }
    : { error: 'This chat has nothing to reply to yet. Start a new chat instead.' };
}
