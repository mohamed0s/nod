import { createContext, useContext } from 'react';
import { summarizesAt } from '../../shared/models';
import { useModels } from '../hooks/use-models';
import type { Bot } from '../lib/bots';
import './chat-context.css';

export const ChatContextTokens = createContext<Record<string, number>>({});

function useContextPercent(chatId: string | undefined, bot?: Bot) {
  const tokens = useContext(ChatContextTokens)[chatId ?? ''];
  const { data } = useModels();
  const choice = bot ? bot.model : data?.selection;
  const window = data?.connections
    .find((item) => item.id === choice?.connectionId)
    ?.models.find((item) => item.id === choice?.modelId)?.contextWindow;
  if (!tokens || !window) return undefined;
  return Math.min(100, Math.round((100 * tokens) / summarizesAt(window)));
}

const about = (percent: number) =>
  `Context ${percent}% full. At 100%, older messages are summed up and the chat goes on.`;

export function ContextRing({ chatId, bot }: { chatId?: string; bot?: Bot }) {
  const percent = useContextPercent(chatId, bot);
  if (percent === undefined) return null;
  return (
    <span className="context-ring" role="img" aria-label={about(percent)} title={about(percent)}>
      <svg viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        <circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray={`${percent} 100`} />
      </svg>
    </span>
  );
}

export function ContextRow({ chatId, bot }: { chatId?: string; bot?: Bot }) {
  const percent = useContextPercent(chatId, bot);
  if (percent === undefined) return null;
  return (
    <div className="panel-row">
      <div className="panel-row-head panel-row-still">
        <span>Context</span>
        <span className="panel-row-value">{percent}% full</span>
      </div>
      <p className="panel-row-note">
        At 100%, older messages are summed up and the chat goes on. They stay in the chat and in
        search.
        {!bot && (
          <>
            {' '}
            Send <code>/clear</code> to start fresh.
          </>
        )}
      </p>
    </div>
  );
}
