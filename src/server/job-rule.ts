import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { z } from 'zod';
import type { MemoryCurator } from '../ports/memory-curator.ts';
import { logFailure } from './failure-log.ts';
import type { Query } from './jobs-shared.ts';

export const jobRuleTables = `
  ALTER TABLE job_profile ADD COLUMN IF NOT EXISTS apply_rule jsonb;
`;

const instructions =
  'Decide whether the owner\'s lasting rules let their assistant apply for jobs by itself, without a new request, when a company is marked no luck or counts as no luck because nobody there referred the owner. userRules is the owner\'s own text, in any language. Answer true only when a rule says to apply in that case, also when it asks to be asked before the final submit. Answer false when no rule speaks of applying for jobs, or a rule forbids it or asks to be asked before applying at all. Reply with only JSON: {"applies":true} or {"applies":false}.';
const reply = z.object({ applies: z.boolean() });
const retryAfter = 10 * 60_000;
const timeout = 30_000;

export function createApplyRule(options: {
  pool: Pool;
  ownerId: string;
  curator?: MemoryCurator;
  changed: () => void;
  signal?: AbortSignal;
}) {
  const { pool, ownerId } = options;
  let checking: string | null = null;
  let failed = { hash: '', at: 0 };

  async function check(rules: string, hash: string) {
    checking = hash;
    try {
      const { applies } = reply.parse(
        await options.curator!.curate(
          { task: 'classify', instructions, input: { userRules: rules }, automatic: true },
          AbortSignal.any([
            AbortSignal.timeout(timeout),
            ...(options.signal ? [options.signal] : []),
          ]),
        ),
      );
      await pool.query(
        `INSERT INTO job_profile(owner_id,apply_rule) VALUES($1,$2)
         ON CONFLICT (owner_id) DO UPDATE SET apply_rule=$2`,
        [ownerId, JSON.stringify({ hash, applies })],
      );
    } catch (error) {
      failed = { hash, at: Date.now() };
      if (!options.signal?.aborted) logFailure('job_apply_rule_check_failed', error);
    } finally {
      checking = null;
      if (!options.signal?.aborted) options.changed();
    }
  }

  return async (client: Query, text: string) => {
    const rules = text.trim();
    if (!rules) return 'missing' as const;
    const hash = createHash('sha256').update(rules).digest('hex');
    const saved = (
      await client.query<{ apply_rule: { hash: string; applies: boolean } | null }>(
        'SELECT apply_rule FROM job_profile WHERE owner_id=$1',
        [ownerId],
      )
    ).rows[0]?.apply_rule;
    if (saved?.hash === hash) return saved.applies ? ('applies' as const) : ('missing' as const);
    if (checking) return 'checking' as const;
    if (
      !options.curator?.configured ||
      (failed.hash === hash && Date.now() - failed.at < retryAfter)
    )
      return 'unknown' as const;
    void check(rules, hash);
    return 'checking' as const;
  };
}
