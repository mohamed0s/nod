import type { PoolClient } from 'pg';
import type { z } from 'zod';
import type { JobPosting } from '../shared/job-postings.ts';

export type Query = Pick<PoolClient, 'query'>;
export type TurnRef = { threadId: string; turnId: string; workspaceDir?: string };
export type Lineage = 'owner' | 'schedule' | 'other';

export const mostListed = 100_000;

export const namedAlias = `a.key NOT LIKE 'linkedin:%'`;

export const careersUrl = `COALESCE(c.careers_url,(SELECT g.url FROM job_career_pages g WHERE g.owner_id=c.owner_id
  AND (g.company_key=c.key OR g.company_key IN (SELECT a.key FROM job_company_aliases a WHERE a.company_id=c.id))
  ORDER BY g.created_at,g.id LIMIT 1))`;

export const toolPosting = ({ peopleLink: _people, ...posting }: JobPosting) => posting;

export function failure(message: string, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

export function parse<T extends z.ZodType>(
  schema: T,
  value: unknown,
  what: string,
  explain?: (issue: z.core.$ZodIssue) => string | undefined,
): z.output<T> {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  const plain = explain?.(issue);
  if (plain) throw failure(plain);
  const path = issue.path.join('.');
  throw failure(`${what}${path ? ` (${path})` : ''}: ${issue.message}`);
}

export function companyLabel(name: string) {
  const text = name
    .replace(/[^\p{L}\p{N} .,&'()-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return [...text].slice(0, 40).join('').trim() || 'this company';
}

export async function chatWaiting(client: Query, ownerId: string, sessionId: string) {
  const { rowCount } = await client.query(
    `SELECT 1 FROM turns w WHERE w.owner_id=$1 AND w.session_id=$2 AND w.status='waiting'
     UNION ALL SELECT 1 FROM approvals a JOIN turns t ON t.id=a.turn_id AND t.owner_id=a.owner_id
       WHERE a.owner_id=$1 AND t.session_id=$2 AND a.status='pending' LIMIT 1`,
    [ownerId, sessionId],
  );
  return Boolean(rowCount);
}

export async function applyChatOf(client: Query, ownerId: string, turn: TurnRef) {
  const { rows } = await client.query<{ company_id: string; session_id: string }>(
    `SELECT c.id AS company_id,u.session_id FROM turns u
     JOIN job_companies c ON c.owner_id=u.owner_id AND c.apply_session_id=u.session_id
     JOIN tasks t ON t.owner_id=u.owner_id AND t.id=u.session_id
     WHERE u.id=$1 AND u.owner_id=$2 AND u.thread_id=$3 AND NOT u.proactive`,
    [turn.turnId, ownerId, turn.threadId],
  );
  const row = rows[0];
  return row ? { companyId: row.company_id, sessionId: row.session_id } : null;
}

export async function rootedIn(client: Query, ownerId: string, turn: TurnRef): Promise<Lineage> {
  const { rows } = await client.query<{ source: string; message_id: string | null }>(
    `WITH RECURSIVE lineage AS (
       SELECT id,parent_turn_id,source,message_id,0 AS depth FROM turns WHERE id=$1 AND owner_id=$2 AND thread_id=$3
       UNION ALL SELECT p.id,p.parent_turn_id,p.source,p.message_id,c.depth+1 FROM turns p
         JOIN lineage c ON c.parent_turn_id=p.id WHERE p.owner_id=$2 AND c.depth<100
     ) SELECT source,message_id FROM lineage ORDER BY depth DESC LIMIT 1`,
    [turn.turnId, ownerId, turn.threadId],
  );
  const root = rows[0];
  return root?.source === 'user' && root.message_id
    ? 'owner'
    : root?.source === 'schedule'
      ? 'schedule'
      : 'other';
}
