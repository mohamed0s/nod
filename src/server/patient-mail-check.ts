import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { Mail, MailCheck } from './integration-result.ts';

const limited =
  /did not answer within 15 seconds|hit its rate limit|\(HTTP 429\b|the read was stopped before its check finished/;
const kept = 'Nod keeps the checks it finished, so a later read goes on from there';

export interface MailPatience {
  eachReadMs: number;
  withoutProgressMs: number;
  betweenMs: number;
  turnMs: number;
  restMs: number;
  together: number;
  remembered: number;
  rememberMs: number;
}

export const mailPatience: MailPatience = {
  eachReadMs: 150_000,
  withoutProgressMs: 75_000,
  betweenMs: 10_000,
  turnMs: 500,
  restMs: 5 * 60_000,
  together: 3,
  remembered: 5000,
  rememberMs: 6 * 60 * 60_000,
};

const keyOf = ({ from, subject, text }: Mail) =>
  createHash('sha256')
    .update(JSON.stringify([from, subject, text]))
    .digest('base64url');

type Results = Awaited<ReturnType<MailCheck>>;

export function rememberedMailCheck(
  check: MailCheck,
  patience = mailPatience,
): { once: MailCheck; patient: MailCheck } {
  const verdicts = new Map<string, { access: boolean; until: number }>();
  let answered = 0;
  let restUntil = 0;
  let retrying = false;
  const recall = (key: string) => {
    const known = verdicts.get(key);
    return known && known.until > Date.now() ? known.access : undefined;
  };
  const wait = (ms: number, signal?: AbortSignal) =>
    ms > 0 ? pause(ms, undefined, { signal }).catch(() => {}) : undefined;
  const waits = (result: Results[number]) => typeof result === 'string' && limited.test(result);

  function reading(emails: Mail[], signal?: AbortSignal) {
    const keys = emails.map(keyOf);
    const results: Results = keys.map(recall);
    const run = async (indexes: number[]) => {
      const answers = await check(
        indexes.map((index) => emails[index]!),
        signal,
      );
      for (const [at, index] of indexes.entries()) {
        const answer = answers[at];
        results[index] = answer;
        if (typeof answer !== 'boolean') continue;
        const key = keys[index]!;
        const access = answer || recall(key) === true;
        results[index] = access;
        answered = Date.now();
        verdicts.delete(key);
        verdicts.set(key, { access, until: Date.now() + patience.rememberMs });
        if (verdicts.size > patience.remembered) verdicts.delete(verdicts.keys().next().value!);
      }
    };
    const left = () =>
      results.flatMap((result, index) => {
        if (!waits(result)) return [];
        const known = recall(keys[index]!);
        if (known === undefined) return [index];
        results[index] = known;
        return [];
      });
    const first = async () => {
      const fresh = results.flatMap((result, index) => (result === undefined ? [index] : []));
      if (fresh.length) await run(fresh);
    };
    return { results, run, left, first };
  }

  return {
    async once(emails, signal) {
      const { results, first } = reading(emails, signal);
      await first();
      return results;
    },
    async patient(emails, signal) {
      const { results, run, left, first } = reading(emails, signal);
      const started = Date.now();
      await first();
      while (
        left().length &&
        !signal?.aborted &&
        Date.now() >= restUntil &&
        Date.now() - started < patience.eachReadMs
      ) {
        if (retrying) {
          await wait(patience.turnMs, signal);
          continue;
        }
        if (Date.now() - Math.max(started, answered) >= patience.withoutProgressMs) {
          restUntil = Date.now() + patience.restMs;
          break;
        }
        retrying = true;
        const began = Date.now();
        try {
          await run(left().slice(0, patience.together));
          if (answered < began) await wait(patience.betweenMs - (Date.now() - began), signal);
        } finally {
          retrying = false;
        }
      }
      return signal?.aborted
        ? results
        : results.map((result) => (waits(result) ? `${String(result)}. ${kept}` : result));
    },
  };
}
