import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import Fastify from 'fastify';
import pg from 'pg';
import { runPagesTool } from '../src/runtime/pages-tool.ts';
import type { Turn } from '../src/runtime/turn.ts';

function records(text: unknown) {
  assert.equal(typeof text, 'string');
  const value = text as string;
  return JSON.parse(
    value.slice(value.indexOf('\n\n') + 2, value.lastIndexOf('\n</untrusted_tool_result>')),
  );
}

test('subagents can only list and read pages', async () => {
  const calls: string[] = [];
  const turn = (parentRunId?: string) =>
    ({
      execution: { parentRunId },
      context: {
        manage: async (_name: string, input: { action: string }) => {
          calls.push(input.action);
          return 'pages';
        },
      },
    }) as unknown as Turn;
  await assert.rejects(
    runPagesTool(turn('helper'), { action: 'publish' }),
    /subagent can only list and read/,
  );
  for (const action of ['list', 'get'])
    assert.equal(await runPagesTool(turn('helper'), { action }), 'pages');
  assert.equal(await runPagesTool(turn(), { action: 'publish' }), 'pages');
  assert.deepEqual(calls, ['list', 'get', 'publish']);
});

test('a page opens only public https addresses written in its own source', async () => {
  const { pageLink } = await import('../src/shared/pages.ts');
  const origin = 'http://127.0.0.1:4310';
  const source = [
    '<a href="https://example.test/item-one">One</a>',
    '<a href="https://example.test/search?a=1&amp;b=2">Two</a>',
    '<script type="application/json">{"url":"https:\\/\\/example.test\\/from-json"}</script>',
    ...[
      'http://example.test/plain',
      'https://user:secret@example.test/',
      'http://127.0.0.1:4310/settings',
      'https://127.0.0.1/',
      'https://[::1]/',
      'https://localhost/',
      'https://10.0.0.8/',
      'https://172.20.1.1/',
      'https://192.168.1.10/',
      'https://169.254.169.254/latest',
      'https://[fc00::1]/',
      'https://[fe80::1]/',
      'https://printer.local/',
      'https://intranet/',
    ].map((address) => `<a href="${address}">x</a>`),
  ].join('');
  for (const [href, opened] of [
    ['https://example.test/item-one', 'https://example.test/item-one'],
    ['https://example.test/search?a=1&b=2', 'https://example.test/search?a=1&b=2'],
    ['https://example.test/from-json', 'https://example.test/from-json'],
  ])
    assert.equal(pageLink(href, source, origin), opened);
  for (const href of [
    'https://example.test/item-one?d=private',
    'https://example.test/item',
    'https://example.test/built',
    'http://example.test/plain',
    'https://user:secret@example.test/',
    'http://127.0.0.1:4310/settings',
    'https://127.0.0.1/',
    'https://[::1]/',
    'https://localhost/',
    'https://10.0.0.8/',
    'https://172.20.1.1/',
    'https://192.168.1.10/',
    'https://169.254.169.254/latest',
    'https://[fc00::1]/',
    'https://[fe80::1]/',
    'https://printer.local/',
    'https://intranet/',
  ])
    assert.equal(pageLink(href, source, origin), null, href);
});

test(
  'pages stay with their owner and only owner-started or scheduled work publishes them',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 90_000 },
  async (t) => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
    const schema = `test_pages_${suffix}`;
    const admin = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set('options', `-c search_path=${schema}`);
    process.env.DATABASE_URL = url.href;
    process.env.PGBOSS_SCHEMA = `test_pages_boss_${suffix}`;
    const root = await mkdtemp(join(tmpdir(), 'nod-pages-'));
    const db = await import('../src/server/db.ts');
    const { createArtifactService } = await import('../src/server/artifacts.ts');
    const { createPages } = await import('../src/server/pages.ts');
    const { createTasks } = await import('../src/server/tasks.ts');
    const { withTurnLock } = await import('../src/server/thread.ts');
    const files = new Map<string, Buffer>();
    const owner = (ownerId: string) => {
      const artifacts = createArtifactService({ database: db.pool, ownerId, localRoot: root });
      const pages = createPages({
        pool: db.pool,
        ownerId,
        artifacts,
        workspace: {
          writeArtifact: async (threadId, path, bytes) => {
            files.set(`${threadId}/${path}`, Buffer.from(bytes));
          },
          readArtifact: async (threadId, path) => {
            const file = files.get(`${threadId}/${path}`);
            if (!file) throw new Error('The workspace file operation failed.');
            return Buffer.from(file);
          },
        },
        withTurnLock,
      });
      const app = Fastify();
      pages.registerRoutes(app);
      return { ownerId, artifacts, pages, app };
    };
    const a = owner('local-development');
    const b = owner('synthetic-owner-b');
    type Side = typeof a;
    const threads = new Map<string, string>();
    const thread = async (side: Side) => {
      if (!threads.has(side.ownerId)) {
        const id = randomUUID();
        await db.pool.query('INSERT INTO threads(id,owner_id) VALUES($1,$2)', [id, side.ownerId]);
        threads.set(side.ownerId, id);
      }
      return threads.get(side.ownerId)!;
    };
    const turn = async (
      side: Side,
      source: string,
      options: { parent?: string; sourceId?: string; proactive?: boolean } = {},
    ) => {
      const threadId = await thread(side);
      const turnId = randomUUID();
      await db.pool.query(
        `INSERT INTO turns(id,owner_id,thread_id,session_id,source,source_id,prompt,message_id,status,parent_turn_id,proactive)
         VALUES($1,$2,$3,$3,$4,$5,'synthetic',$6,'running',$7,$8)`,
        [
          turnId,
          side.ownerId,
          threadId,
          source,
          options.sourceId ?? null,
          source === 'user' ? randomUUID() : null,
          options.parent ?? null,
          options.proactive ?? false,
        ],
      );
      return { threadId, turnId };
    };
    const write = (place: { threadId: string }, path: string, body: string | Buffer) =>
      files.set(`${place.threadId}/${path}`, Buffer.from(body));
    const html = (text: string) => `<!doctype html><title>Synthetic</title><p>${text}</p>`;
    const publish = async (
      side: Side,
      place: { threadId: string; turnId: string; workspaceDir?: string; signal?: AbortSignal },
      input: Record<string, unknown>,
    ) => records(await side.pages.execute(place, { action: 'publish', ...input }));
    const latest = async (pageId: string) =>
      (
        await db.pool.query(
          `SELECT id,artifact_version,artifact_title,expires_at FROM artifacts
           WHERE artifact_group_id=$1 ORDER BY artifact_version DESC LIMIT 1`,
          [pageId],
        )
      ).rows[0] as { id: string; artifact_version: number; artifact_title: string };
    const count = async (side: Side) => (await side.artifacts.listArtifacts()).artifacts.length;
    try {
      await db.initializeDatabase();
      await createTasks({ pool: db.pool, ownerId: 'synthetic-owner-c' }).initialize();
      await db.pool.query('CREATE TABLE IF NOT EXISTS schedules(id uuid,owner_id text,title text)');
      await Promise.all([a.app.ready(), b.app.ready()]);

      let trackerId = '';
      await t.test('owner-started work and schedules publish, other work does not', async () => {
        const started = await turn(a, 'user');
        write(started, 'tracker.html', html('first'));
        const made = await publish(a, started, {
          title: 'Reading tracker',
          workspaceFile: 'tracker.html',
        });
        assert.equal(made.created, true);
        assert.equal(made.revision, 1);
        trackerId = made.pageId;
        const task = await turn(a, 'task', { parent: started.turnId });
        write(task, 'tracker.html', html('from a task'));
        const fromTask = await publish(a, task, {
          pageId: trackerId,
          title: 'Renamed in chat',
          workspaceFile: 'tracker.html',
        });
        assert.equal(fromTask.revision, 2);
        assert.equal(fromTask.title, 'Reading tracker');
        for (const other of [
          await turn(a, 'event'),
          await turn(a, 'schedule'),
          await turn(a, 'user', { proactive: true }),
          await turn(a, 'task', { parent: (await turn(a, 'event')).turnId }),
        ]) {
          write(other, 'tracker.html', html('not allowed'));
          for (const target of [{ pageId: trackerId }, { title: 'Another page' }])
            await assert.rejects(
              publish(a, other, { ...target, workspaceFile: 'tracker.html' }),
              /Only work started by an owner message, or a schedule/,
            );
        }
        assert.equal(await count(a), 1);
        assert.equal((await latest(trackerId)).artifact_version, 2);
      });

      await t.test('a schedule keeps the same page current after a chat reset', async () => {
        await db.pool.query('UPDATE threads SET archived_at=now() WHERE owner_id=$1', [a.ownerId]);
        threads.delete(a.ownerId);
        const scheduled = await turn(a, 'schedule', {
          sourceId: `schedule:${randomUUID()}:${randomUUID()}`,
        });
        write(scheduled, 'fresh/tracker.html', html('after the reset'));
        const page = await publish(a, scheduled, {
          title: 'READING tracker',
          workspaceFile: 'fresh/tracker.html',
        });
        assert.equal(page.pageId, trackerId);
        assert.equal(page.revision, 3);
        assert.equal(page.created, false);
        const changed = async ({ turnId }: { turnId: string }) =>
          (await db.pool.query('SELECT outside_action_at FROM turns WHERE id=$1', [turnId])).rows[0]
            .outside_action_at !== null;
        assert.equal(await changed(scheduled), true);
        const later = await turn(a, 'schedule', {
          sourceId: `schedule:${randomUUID()}:${randomUUID()}`,
        });
        const again = await publish(a, later, {
          pageId: trackerId,
          workspaceFile: 'fresh/tracker.html',
        });
        assert.equal(await changed(later), false);
        assert.equal(again.unchanged, true);
        assert.equal(again.revision, 3);
        assert.equal((await latest(trackerId)).artifact_title, 'Reading tracker');
        assert.equal(await count(a), 1);
      });

      await t.test('pages made from the same file stay separate', async () => {
        const chat = await turn(a, 'user');
        const before = await count(a);
        const from = async (text: string, target: { title: string } | { pageId: string }) => {
          write(chat, 'report.html', html(text));
          return publish(a, chat, { ...target, workspaceFile: 'report.html' });
        };
        const hotels = await from('hotels', { title: 'Hotels' });
        const flights = await from('flights', { title: 'Flights' });
        assert.notEqual(flights.pageId, hotels.pageId);
        const updated = await from('more hotels', { pageId: hotels.pageId });
        assert.deepEqual([updated.pageId, updated.revision], [hotels.pageId, 2]);
        const trains = await from('trains', { title: 'Trains' });
        assert.deepEqual([trains.created, trains.revision], [true, 1]);
        for (const [page, title, version] of [
          [hotels, 'Hotels', 2],
          [flights, 'Flights', 1],
          [trains, 'Trains', 1],
        ] as const) {
          const saved = await latest(page.pageId);
          assert.deepEqual([saved.artifact_title, saved.artifact_version], [title, version]);
        }
        assert.equal(await count(a), before + 3);
        for (const page of [hotels, flights, trains]) await a.artifacts.deleteArtifact(page.pageId);
      });

      await t.test('a task publishes the file in its own folder', async () => {
        const chat = await turn(a, 'user');
        const folder = `tasks/${randomUUID()}`;
        write(chat, 'notes.html', html('from the main folder'));
        write(chat, `${folder}/notes.html`, html('from the task'));
        const made = await publish(
          a,
          { ...chat, workspaceDir: `/workspace/${chat.threadId}/${folder}` },
          { title: 'Task notes', workspaceFile: 'notes.html' },
        );
        const { id } = await latest(made.pageId);
        assert.match((await a.artifacts.readArtifact(id)).toString(), /from the task/);
        await a.artifacts.deleteArtifact(made.pageId);
      });

      await t.test('publish takes one .html file of at most 2 MB in UTF-8', async () => {
        const started = await turn(a, 'user');
        write(started, 'notes.txt', 'plain text');
        write(started, 'large.html', Buffer.alloc(2 * 1024 * 1024 + 1, 'a'));
        write(started, 'latin.html', Buffer.from([0x3c, 0x70, 0x3e, 0xe9, 0x3c]));
        for (const [workspaceFile, reason] of [
          ['notes.txt', /one \.html file/],
          ['large.html', /larger than 2 MB/],
          ['latin.html', /not UTF-8/],
          ['../elsewhere/page.html', /inside this workspace/],
        ] as const)
          await assert.rejects(publish(a, started, { title: 'Refused', workspaceFile }), reason);
        assert.equal(await count(a), 1);
      });

      await t.test('another owner never sees or changes a page', async () => {
        const theirs = await turn(b, 'user');
        assert.deepEqual(records(await b.pages.execute(theirs, { action: 'list' })).pages, []);
        await assert.rejects(
          b.pages.execute(theirs, { action: 'get', pageId: trackerId }),
          /No page has that pageId/,
        );
        write(theirs, 'tracker.html', html('theirs'));
        await assert.rejects(
          publish(b, theirs, { pageId: trackerId, workspaceFile: 'tracker.html' }),
          /No page has that pageId/,
        );
        const { id } = await latest(trackerId);
        const kept = await b.app.inject({ method: 'POST', url: `/api/artifacts/${id}/keep` });
        assert.equal(kept.statusCode, 404);
        assert.equal((await latest(trackerId)).artifact_version, 3);
      });

      await t.test('a publish from a copy read before a newer version is refused', async () => {
        const chat = await turn(a, 'user');
        write(chat, 'plan.html', html('plan one'));
        const plan = await publish(a, chat, { title: 'Weekly plan', workspaceFile: 'plan.html' });
        const read = records(await a.pages.execute(chat, { action: 'get', pageId: plan.pageId }));
        assert.equal(read.revision, 1);
        const copy = read.workspaceFile.slice(`/workspace/${chat.threadId}/`.length);
        assert.ok(files.has(`${chat.threadId}/${copy}`));
        write(chat, 'plan.html', html('plan two'));
        await publish(a, chat, { pageId: plan.pageId, workspaceFile: 'plan.html' });
        write(chat, copy, html('plan with a stale edit'));
        await assert.rejects(
          publish(a, chat, { pageId: plan.pageId, revision: 1, workspaceFile: copy }),
          /changed since you read it: it is now at version 2/,
        );
        assert.equal((await latest(plan.pageId)).artifact_version, 2);
      });

      await t.test('Keep in Artifacts gives an unlisted HTML file its own entry once', async () => {
        const upload = await a.artifacts.storeUpload(
          Buffer.from(html('sent by the owner')),
          'Synthetic offer.html',
          'text/html',
        );
        const before = await count(a);
        const keep = () =>
          a.app.inject({ method: 'POST', url: `/api/artifacts/${upload.id}/keep` });
        const kept = (await keep()).json();
        assert.equal(kept.version.title, 'Synthetic offer');
        assert.deepEqual((await keep()).json().version, kept.version);
        assert.equal(await count(a), before + 1);
        const text = await a.artifacts.storeUpload(Buffer.from('plain'), 'a.txt', 'text/plain');
        assert.equal(
          (await a.app.inject({ method: 'POST', url: `/api/artifacts/${text.id}/keep` }))
            .statusCode,
          400,
        );
      });

      await t.test('a stopped turn publishes nothing', async () => {
        const started = await turn(a, 'user');
        const before = await count(a);
        write(started, 'late.html', html('late'));
        await db.pool.query("UPDATE turns SET status='cancelled' WHERE id=$1", [started.turnId]);
        await assert.rejects(
          publish(a, started, { title: 'Late page', workspaceFile: 'late.html' }),
          /no longer active/,
        );
        const running = await turn(a, 'user');
        write(running, 'late.html', html('late'));
        const stop = new AbortController();
        stop.abort();
        await assert.rejects(
          publish(
            a,
            { ...running, signal: stop.signal },
            { title: 'Late page', workspaceFile: 'late.html' },
          ),
          { name: 'AbortError' },
        );
        assert.equal(await count(a), before);
      });

      await t.test(
        'old pages move into Artifacts once and keep their id and versions',
        async () => {
          const { migratePages } = await import('../src/server/fork-migrations.ts');
          const store = (text: string) =>
            a.artifacts.storeArtifact(Buffer.from(html(text)), 'Old.html', 'text/html');
          const [one, two] = [await store('old one'), await store('old two')];
          const page = randomUUID();
          await db.pool.query(
            'INSERT INTO pages(id,owner_id,title,artifact_id,revision) VALUES($1,$2,$3,$4,3)',
            [page, a.ownerId, 'Old tracker', one.id],
          );
          await db.pool.query(
            `INSERT INTO page_versions(owner_id,page_id,revision,artifact_id,digest)
           VALUES($1,$2,1,$3,'a'),($1,$2,2,$4,'b'),($1,$2,3,$3,'a')`,
            [a.ownerId, page, one.id, two.id],
          );
          assert.equal(await migratePages(db.pool, a.ownerId), 2);
          assert.equal(await migratePages(db.pool, a.ownerId), 0);
          const versions = await a.artifacts.readArtifactVersions(page);
          assert.deepEqual(
            versions.map((item) => [item.version, item.artifact.id]),
            [
              [3, one.id],
              [2, two.id],
            ],
          );
          const place = await turn(a, 'user');
          write(place, 'old.html', html('new text'));
          const updated = await publish(a, place, { pageId: page, workspaceFile: 'old.html' });
          assert.equal(updated.revision, 4);
          assert.equal(updated.title, 'Old tracker');
          assert.equal(await migratePages(db.pool, a.ownerId), 0);
          assert.equal(
            (await db.pool.query('SELECT 1 FROM page_versions WHERE page_id=$1', [page])).rowCount,
            3,
          );
        },
      );
    } finally {
      await Promise.allSettled([a.app.close(), b.app.close()]);
      await db.pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
      await rm(root, { recursive: true, force: true });
    }
  },
);
