import { createHash } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import type { Mail, MailCheck } from './integration-result.ts';

const limited =
  /did not answer within 15 seconds|hit its rate limit|the read was stopped before its check finished/;
const stillWaiting =
  'the check model allows only a few requests a minute, so this email still waits for its check. Read it again in a minute: Nod keeps the checks it finished and goes on with the rest';

export interface MailPatience {
  eachReadMs: number;
  withoutProgressMs: number;
  betweenMs: number;
  restMs: number;
  together: number;
  remembered: number;
  rememberMs: number;
}

export const mailPatience: MailPatience = {
  eachReadMs: 150_000,
  withoutProgressMs: 75_000,
  betweenMs: 10_000,
  restMs: 5 * 60_000,
  together: 3,
  remembered: 5000,
  rememberMs: 6 * 60 * 60_000,
};

const keyOf = ({ from, subject, text }: Mail) =>
  createHash('sha256')
    .update(JSON.stringify([from, subject, text]))
    .digest('base64url');

export function patientMailCheck(check: MailCheck, patience = mailPatience): MailCheck {
  const verdicts = new Map<string, { access: boolean; until: number }>();
  const recall = (key: string) => {
    const known = verdicts.get(key);
    return known && known.until > Date.now() ? known.access : undefined;
  };
  let restUntil = 0;
  return async (emails, signal) => {
    const keys = emails.map(keyOf);
    const results: Awaited<ReturnType<MailCheck>> = keys.map(recall);
    const started = Date.now();
    let progress = started;
    const run = async (indexes: number[]) => {
      const answers = await check(
        indexes.map((index) => emails[index]!),
        signal,
      );
      for (const [at, index] of indexes.entries()) {
        const answer = answers[at];
        results[index] = answer;
        if (typeof answer !== 'boolean') continue;
        progress = Date.now();
        verdicts.delete(keys[index]!);
        verdicts.set(keys[index]!, { access: answer, until: Date.now() + patience.rememberMs });
        if (verdicts.size > patience.remembered) verdicts.delete(verdicts.keys().next().value!);
      }
    };
    const waits = (result: (typeof results)[number]) =>
      typeof result === 'string' && limited.test(result);
    const left = () => results.flatMap((result, index) => (waits(result) ? [index] : []));
    const fresh = results.flatMap((result, index) => (result === undefined ? [index] : []));
    if (fresh.length) await run(fresh);
    while (
      left().length &&
      !signal?.aborted &&
      Date.now() >= restUntil &&
      Date.now() - started < patience.eachReadMs
    ) {
      if (Date.now() - progress >= patience.withoutProgressMs) {
        restUntil = Date.now() + patience.restMs;
        break;
      }
      const began = Date.now();
      const before = progress;
      await run(left().slice(0, patience.together));
      const rest = patience.betweenMs - (Date.now() - began);
      if (progress === before && rest > 0) await pause(rest, undefined, { signal }).catch(() => {});
    }
    return signal?.aborted
      ? results
      : results.map((result) => (waits(result) ? stillWaiting : result));
  };
}
