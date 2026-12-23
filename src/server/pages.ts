import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { z } from 'zod';
import { fileName } from '../shared/files.ts';
import { pageBytes, pageTitle } from '../shared/pages.ts';
import { untrustedBlock } from '../shared/untrusted.ts';
import type { Workspace } from '../ports/computer.ts';
import { artifactView, type ArtifactService } from './artifacts.ts';
import { lockKey } from './locks.ts';
import { afterCommit, transaction } from './transaction.ts';
import { markTurnChanged } from './turn-work.ts';

type Query = Pick<PoolClient, 'query'>;
type TurnRef = { threadId: string; turnId: string; signal?: AbortSignal };

interface PageRow {
  id: string;
  title: string;
  revision: number;
  artifact_id: string;
  updated_at: Date;
}

const megabytes = `${pageBytes / 1024 / 1024} MB`;
const refused = 'Only work started by an owner message, or a schedule, can publish a page.';
const scheduleSource = /^schedule:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:/i;
const title = z.string().transform(pageTitle).pipe(z.string().min(1, 'A page needs a title.'));
const toolInput = z.discriminatedUnion('action', [
  z.object({ action: z.literal('list') }).strict(),
  z.object({ action: z.literal('get'), pageId: z.uuid() }).strict(),
  z
    .object({
      action: z.literal('publish'),
      title: title.optional(),
      workspaceFile: z.string().min(1).max(4096),
      pageId: z.uuid().optional(),
      revision: z.number().int().positive().optional(),
    })
    .strict()
    .refine((value) => value.title || value.pageId, 'Give a title, or the pageId to update.'),
]);

function failure(message: string, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function workspacePath(threadId: string, value: string) {
  const base = `/workspace/${threadId}`;
  const path = posix.resolve(base, value);
  if (value.includes('\0') || value.includes('\\') || !path.startsWith(`${base}/`))
    throw failure(`Use a file inside this workspace (${base}).`);
  if (!/\.html?$/i.test(path)) throw failure('A page is one .html file.');
  return path;
}

function checkPage(bytes: Buffer, where: string) {
  if (bytes.length > pageBytes)
    throw failure(`${where} is larger than ${megabytes}, the most a page holds.`);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw failure(`${where} is not UTF-8 text.`);
  }
  if (!text.trim()) throw failure(`${where} is empty.`);
}

const toolView = (row: PageRow) => ({
  pageId: row.id,
  title: row.title,
  revision: row.revision,
  updatedAt: row.updated_at.toISOString(),
});

export function createPages(options: {
  pool: Pool;
  ownerId: string;
  artifacts: Pick<ArtifactService, 'readArtifact' | 'publishArtifact'>;
  workspace?: Pick<Workspace, 'writeArtifact' | 'readArtifact'>;
  withTurnLock?: <T>(
    turn: string | { turnId: string; signal: AbortSignal },
    operation: (client: PoolClient) => Promise<T>,
  ) => Promise<T>;
  changed?: () => void;
}) {
  const { pool, ownerId } = options;
  const changed = options.changed ?? (() => {});

  async function pages(client: Query, filter: { id?: string; title?: string } = {}) {
    return (
      await client.query<PageRow>(
        `SELECT artifact_group_id AS id,COALESCE(artifact_title,name) AS title,artifact_version AS revision,
           id AS artifact_id,created_at AS updated_at
         FROM (SELECT DISTINCT ON (artifact_group_id) * FROM artifacts
           WHERE owner_id=$1 AND artifact_group_id IS NOT NULL AND deleting_at IS NULL
             AND ($2::uuid IS NULL OR artifact_group_id=$2)
           ORDER BY artifact_group_id,artifact_version DESC) latest
         WHERE mime_type='text/html' AND ($3::text IS NULL OR lower(COALESCE(artifact_title,name))=lower($3))
         ORDER BY created_at DESC,id LIMIT 100`,
        [ownerId, filter.id ?? null, filter.title ?? null],
      )
    ).rows;
  }

  async function allowed(client: Query, turn: TurnRef) {
    const { rows } = await client.query<{
      source: string;
      source_id: string | null;
      message_id: string | null;
      proactive: boolean;
    }>(
      `WITH RECURSIVE lineage AS (
         SELECT id,parent_turn_id,source,source_id,message_id,proactive,0 AS depth FROM turns
           WHERE id=$1 AND owner_id=$2 AND thread_id=$3
         UNION ALL SELECT p.id,p.parent_turn_id,p.source,p.source_id,p.message_id,p.proactive,c.depth+1
           FROM turns p JOIN lineage c ON c.parent_turn_id=p.id WHERE p.owner_id=$2 AND c.depth<100
       ) SELECT source,source_id,message_id,proactive FROM lineage ORDER BY depth`,
      [turn.turnId, ownerId, turn.threadId],
    );
    const root = rows.at(-1);
    if (
      !root ||
      rows.some((row) => row.proactive) ||
      !(
        (root.source === 'schedule' && scheduleSource.test(root.source_id ?? '')) ||
        (root.source === 'user' && root.message_id)
      )
    )
      throw failure(refused, 403);
  }

  async function target(
    client: Query,
    input: { pageId?: string; title?: string; revision?: number },
  ) {
    const found = await pages(
      client,
      input.pageId ? { id: input.pageId } : { title: input.title! },
    );
    if (input.pageId && !found.length)
      throw failure('No page has that pageId. Read pages list for the pages and their ids.', 404);
    if (found.length > 1)
      throw failure(
        'More than one page has that title. Use its pageId from pages list to update one.',
        409,
      );
    const row = found[0];
    if (input.revision !== undefined && row?.revision !== input.revision)
      throw failure(
        row
          ? `The page changed since you read it: it is now at version ${row.revision}, and you edited version ${input.revision}. Read it again with pages get, make your change on that copy, then publish with revision ${row.revision}.`
          : 'No page has that title. Leave out revision to make a new page.',
        409,
      );
    return row;
  }

  async function publish(
    turn: TurnRef,
    input: { title?: string; workspaceFile: string; pageId?: string; revision?: number },
  ) {
    const { workspace, withTurnLock } = options;
    if (!workspace || !withTurnLock) throw failure('The workspace is unavailable.', 503);
    await allowed(pool, turn);
    const path = workspacePath(turn.threadId, input.workspaceFile);
    const relative = posix.relative(`/workspace/${turn.threadId}`, path);
    let bytes: Buffer;
    try {
      bytes = Buffer.from(
        await workspace.readArtifact(turn.threadId, relative, pageBytes, 'publication'),
      );
    } catch (error) {
      throw failure(
        `Nod couldn't read ${path} (${error instanceof Error ? error.message : String(error)}). A page is one .html file of at most ${megabytes}.`,
      );
    }
    checkPage(bytes, path);
    await target(pool, input);
    let cleanup: (() => Promise<void>) | undefined;
    const { turnId, signal } = turn;
    try {
      return await withTurnLock(signal ? { turnId, signal } : turnId, async (client) => {
        await lockKey(client, `pages:${ownerId}`);
        await allowed(client, turn);
        const existing = await target(client, input);
        const name = existing?.title ?? input.title!;
        const saved = await options.artifacts.publishArtifact(
          turn.threadId,
          `/workspace/${turn.threadId}/pages/${existing?.id ?? randomUUID()}.html`,
          `${fileName(name.replace(/[/\\]/g, '-'))}.html`,
          async () => bytes,
          client,
          (undo) => {
            cleanup = undo;
          },
          existing?.id,
        );
        await client.query('UPDATE artifacts SET artifact_title=$3 WHERE id=$1 AND owner_id=$2', [
          saved.id,
          ownerId,
          name,
        ]);
        const page = (await pages(client, { id: saved.version!.id }))[0]!;
        const unchanged = existing?.artifact_id === saved.id;
        if (!unchanged) await markTurnChanged(client, ownerId, turnId);
        afterCommit(client, changed);
        return { ...toolView(page), created: !existing && page.revision === 1, unchanged };
      });
    } catch (error) {
      await cleanup?.().catch(() => {});
      throw error;
    }
  }

  async function execute(turn: TurnRef, raw: unknown) {
    const parsed = toolInput.safeParse(raw);
    if (!parsed.success)
      throw failure(`The pages request is not valid: ${parsed.error.issues[0]?.message}`);
    const request = parsed.data;
    const result = async (): Promise<unknown> => {
      if (request.action === 'list') return { pages: (await pages(pool)).map(toolView) };
      if (request.action === 'publish') return publish(turn, request);
      if (!options.workspace) throw failure('The workspace is unavailable.', 503);
      const row = await target(pool, request);
      const path = `pages/${row!.id}.html`;
      await options.workspace.writeArtifact(
        turn.threadId,
        path,
        await options.artifacts.readArtifact(row!.artifact_id),
        turn.signal,
      );
      return { ...toolView(row!), workspaceFile: `/workspace/${turn.threadId}/${path}` };
    };
    return untrustedBlock('pages', JSON.stringify(await result()));
  }

  async function keep(id: string) {
    return transaction(async (client) => {
      const row = (
        await client.query<{
          name: string;
          mime_type: string;
          artifact_group_id: string | null;
        }>(
          'SELECT * FROM artifacts WHERE id=$1 AND owner_id=$2 AND deleting_at IS NULL FOR UPDATE',
          [z.uuid().parse(id), ownerId],
        )
      ).rows[0];
      if (!row) throw failure('The file is unavailable.', 404);
      if (row.mime_type !== 'text/html' && !/\.html?$/i.test(row.name))
        throw failure('Only an HTML file can be kept as a page.');
      if (row.artifact_group_id) return artifactView(row);
      const kept = await client.query(
        `UPDATE artifacts SET artifact_group_id=gen_random_uuid(),artifact_version=1,artifact_title=$3,
           artifact_type='docs',expires_at=NULL WHERE id=$1 AND owner_id=$2 RETURNING *`,
        [id, ownerId, pageTitle(row.name.replace(/\.html?$/i, '')) || 'Page'],
      );
      afterCommit(client, changed);
      return artifactView(kept.rows[0]);
    }, pool);
  }

  function registerRoutes(app: FastifyInstance) {
    app.post<{ Params: { id: string } }>('/api/artifacts/:id/keep', (request) =>
      keep(request.params.id),
    );
  }

  return { execute, keep, registerRoutes };
}
