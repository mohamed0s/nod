import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { JobPersonStatus } from '../shared/job-companies.ts';
import type { JobAcceptsView } from '../shared/job-mail.ts';
import { fold } from './job-urls.ts';
import { failure, parse, type Query } from './jobs-shared.ts';

export const jobAcceptTables = `
  DO $$ BEGIN
    IF to_regclass('job_unmatched_accepts') IS NULL THEN
      CREATE TABLE job_unmatched_accepts (
        id uuid PRIMARY KEY, owner_id text NOT NULL, name text NOT NULL, accepted_at timestamptz NOT NULL
      );
      WITH lost AS (
        DELETE FROM job_events WHERE source='gmail' AND kind='mail_unmatched' AND detail='accept'
          AND created_at>now()-interval '14 days' RETURNING owner_id,created_at
      ), since AS (SELECT owner_id,min(created_at) AS at FROM lost GROUP BY owner_id)
      UPDATE job_profile p SET mail_run=jsonb_set(p.mail_run,'{retryFrom}',to_jsonb(s.at)) FROM since s
      WHERE p.owner_id=s.owner_id AND jsonb_typeof(p.mail_run)='object'
        AND (p.mail_run->>'retryFrom' IS NULL OR (p.mail_run->>'retryFrom')::timestamptz>s.at);
    END IF;
  END $$;
  DELETE FROM job_unmatched_accepts WHERE accepted_at<=now()-interval '30 days';
  CREATE INDEX IF NOT EXISTS job_unmatched_accepts_owner ON job_unmatched_accepts(owner_id,accepted_at DESC);
`;

type AcceptRow = { id: string; name: string; accepted_at: Date };

async function waiting(client: Query, ownerId: string) {
  return (
    await client.query<AcceptRow>(
      `SELECT id,name,accepted_at FROM job_unmatched_accepts
       WHERE owner_id=$1 AND accepted_at>now()-interval '30 days' ORDER BY accepted_at DESC,id`,
      [ownerId],
    )
  ).rows;
}

export const sameStart = (name: string, key: string) =>
  Boolean(key) && `${fold(name)} `.startsWith(`${key} `);

export async function acceptMails(client: Query, ownerId: string) {
  return (
    await client.query<{ id: string; name: string; mail: string }>(
      `SELECT a.id,a.name,e.source_ref AS mail FROM job_unmatched_accepts a
       JOIN job_events e ON e.owner_id=a.owner_id AND e.source='gmail' AND e.detail='accept'
         AND e.kind IN ('mail_unmatched','mail_ambiguous') AND e.created_at=a.accepted_at
       WHERE a.owner_id=$1 AND a.accepted_at>now()-interval '30 days'
       ORDER BY a.accepted_at DESC,a.id`,
      [ownerId],
    )
  ).rows;
}

export async function keepAccept(client: Query, ownerId: string, name: string, at: string) {
  await client.query(
    'INSERT INTO job_unmatched_accepts(id,owner_id,name,accepted_at) VALUES($1,$2,$3,$4)',
    [randomUUID(), ownerId, name, at],
  );
}

export async function dropOldAccepts(client: Query, ownerId: string) {
  await client.query(
    `DELETE FROM job_unmatched_accepts WHERE owner_id=$1 AND accepted_at<=now()-interval '30 days'`,
    [ownerId],
  );
}

export async function forgetAccept(
  client: Query,
  ownerId: string,
  person: { name: string; accepted_at: Date | null },
) {
  const at = (person.accepted_at ?? new Date()).getTime();
  const away = (row: AcceptRow) => Math.abs(row.accepted_at.getTime() - at);
  const [nearest] = (await waiting(client, ownerId))
    .filter((row) => sameStart(person.name, fold(row.name)))
    .sort((a, b) => away(a) - away(b));
  if (nearest) await takeAccept(client, ownerId, nearest.id);
}

export async function takeAccept(client: Query, ownerId: string, id: string) {
  const { rows } = await client.query<AcceptRow>(
    'DELETE FROM job_unmatched_accepts WHERE owner_id=$1 AND id=$2 RETURNING id,name,accepted_at',
    [ownerId, parse(z.uuid(), id, 'The accept id')],
  );
  if (!rows[0]) throw failure('This accept is no longer waiting. Reload the page.', 404);
  return rows[0].accepted_at.toISOString();
}

export function createJobAccepts(options: {
  pool: Pool;
  ownerId: string;
  accept: (client: Query, personId: string, at: string) => Promise<unknown>;
  owned: <T>(operation: (client: PoolClient) => Promise<T>) => Promise<T>;
}) {
  const { pool, ownerId } = options;

  async function view(client: Query): Promise<JobAcceptsView> {
    const accepts = await waiting(client, ownerId);
    const { rows: people } = accepts.length
      ? await client.query<JobAcceptsView['people'][number]>(
          `SELECT p.id,COALESCE(NULLIF(p.name,''),p.profile_key) AS name,c.name AS company FROM job_people p
           JOIN job_companies c ON c.owner_id=p.owner_id AND c.id=p.company_id
           WHERE p.owner_id=$1 AND p.status='invited' ORDER BY lower(p.name),p.id`,
          [ownerId],
        )
      : { rows: [] };
    return {
      accepts: accepts.map((row) => ({
        id: row.id,
        name: row.name,
        at: row.accepted_at.toISOString(),
      })),
      people,
    };
  }

  function registerRoutes(app: FastifyInstance) {
    app.get('/api/jobs/accepts', () => view(pool));
    app.post<{ Params: { id: string } }>('/api/jobs/accepts/:id', async (request) => {
      const { personId } = parse(
        z.object({ personId: z.uuid() }).strict(),
        request.body,
        'The person who accepted',
      );
      return options.owned(async (client) => {
        const at = await takeAccept(client, ownerId, request.params.id);
        const person = (
          await client.query<{ name: string; status: JobPersonStatus }>(
            `SELECT COALESCE(NULLIF(name,''),profile_key) AS name,status FROM job_people
             WHERE owner_id=$1 AND id=$2 FOR UPDATE`,
            [ownerId, personId],
          )
        ).rows[0];
        if (!person) throw failure('Person not found.', 404);
        if (person.status !== 'invited')
          throw failure(
            `${person.name} is already ${person.status}, so this accept stays in the list. Choose someone still invited, add them, or dismiss it.`,
            409,
          );
        await options.accept(client, personId, at);
        return view(client);
      });
    });
    app.delete<{ Params: { id: string } }>('/api/jobs/accepts/:id', async (request) =>
      options.owned(async (client) => {
        await takeAccept(client, ownerId, request.params.id);
        return view(client);
      }),
    );
  }

  return { registerRoutes };
}
