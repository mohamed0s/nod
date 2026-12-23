import { setTimeout as pause } from 'node:timers/promises';
import {
  createAssistantMessageEventStream,
  type Api,
  type AssistantMessage,
  type AssistantMessageEvent,
  type Context,
  type Model,
  type SimpleStreamOptions,
} from '@earendil-works/pi-ai';
import { modelQuotaFailure } from '../../shared/model-quota.ts';
import type { ModelRequestFacts } from './traces.ts';

export interface RequestPatience {
  eachMs: number;
  totalMs: number;
}

export const lastModelPatience: RequestPatience = { eachMs: 65_000, totalMs: 150_000 };
export const backedUpPatience: RequestPatience = { eachMs: 20_000, totalMs: 45_000 };

type Stream = (
  model: Model<Api>,
  context: Context,
  options?: SimpleStreamOptions,
) => ReturnType<typeof createAssistantMessageEventStream>;

const margin = 250;
const opensAt = new Map<string, number>();

export function retryAfterHeader(headers: Pick<Headers, 'get'>, now = Date.now()) {
  const exact = Number(headers.get('retry-after-ms'));
  if (exact > 0) return exact;
  const value = headers.get('retry-after')?.trim();
  if (!value) return undefined;
  const ms = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return ms > 0 ? ms : undefined;
}

function statedDelay(text: string) {
  const google = /\bretryDelay["']?:\s*["']?(\d+(?:\.\d+)?)s\b/i.exec(text);
  if (google) return Number(google[1]) * 1000;
  const said =
    /\b(?:retry|try again)\s+(?:in|after)\s+(?:(\d+)\s*m(?:in(?:ute)?s?)?\b\s*|(\d+)m(?=\d))?(?:(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|secs?|seconds?)\b)?/i.exec(
      text,
    );
  if (!said) return undefined;
  const minutes = Number(said[1] ?? said[2] ?? 0) * 60_000;
  const rest = Number(said[3] ?? 0) * (/^m/i.test(said[4] ?? '') ? 1 : 1000);
  return minutes + rest || undefined;
}

export function limitWait(text: string, retryAfterMs?: number) {
  const quota = modelQuotaFailure(text);
  if (quota && quota.kind !== 'minute_quota') return undefined;
  if (!quota && !/\b429\b|rate[_\s-]?limit|too many requests/i.test(text)) return undefined;
  return retryAfterMs ?? statedDelay(text);
}

export function waitOutLimits(
  stream: Stream,
  options: {
    connection: string;
    patience: RequestPatience;
    facts(message: AssistantMessage): ModelRequestFacts | undefined;
    waiting?(model: string, ms: number): void;
  },
): Stream {
  const { patience } = options;
  return (model, context, streamOptions) => {
    if (streamOptions?.maxRetries === 0) return stream(model, context, streamOptions);
    const gate = `${options.connection}/${model.id}`;
    const signal = streamOptions?.signal;
    const out = createAssistantMessageEventStream();
    let waited = 0;
    const held = () => {
      const ms = (opensAt.get(gate) ?? 0) - Date.now();
      if (ms <= 0) opensAt.delete(gate);
      return ms;
    };
    const accepts = (ms: number) => ms <= patience.eachMs && waited + ms <= patience.totalMs;
    const waitTurn = async () => {
      for (let ms = held(); ms > 0 && !signal?.aborted && accepts(ms); ms = held()) {
        waited += ms;
        options.waiting?.(model.name, ms);
        await pause(ms, undefined, { signal }).catch(() => {});
      }
    };
    const attempt = async (upstream: ReturnType<Stream>) => {
      let start: AssistantMessageEvent | undefined;
      let sent = false;
      for await (const event of upstream) {
        if (!sent && event.type === 'start') {
          start = event;
          continue;
        }
        if (!sent && event.type === 'error' && !signal?.aborted) {
          const ms = limitWait(
            event.error.errorMessage ?? '',
            options.facts(event.error)?.retryAfterMs,
          );
          if (ms !== undefined) {
            opensAt.set(gate, Math.max(opensAt.get(gate) ?? 0, Date.now() + ms + margin));
            if (accepts(held())) return true;
          }
        }
        if (!sent && start) out.push(start);
        sent = true;
        out.push(event);
      }
      out.end(await upstream.result());
      return false;
    };
    const run = async () => {
      do {
        await waitTurn();
        if (waited) signal?.throwIfAborted();
      } while (await attempt(stream(model, context, streamOptions)));
    };
    void run().catch((error: unknown) => {
      const failed: AssistantMessage = {
        role: 'assistant',
        content: [],
        api: model.api,
        provider: model.provider,
        model: model.id,
        usage: {
          input: 0,
          output: 0,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
        stopReason: signal?.aborted ? 'aborted' : 'error',
        errorMessage: error instanceof Error ? error.message : String(error),
        timestamp: Date.now(),
      };
      out.push({
        type: 'error',
        reason: signal?.aborted ? 'aborted' : 'error',
        error: failed,
      });
      out.end(failed);
    });
    return out;
  };
}
