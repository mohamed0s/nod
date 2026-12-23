import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import test from 'node:test';
import pg from 'pg';
import type { AgentSessionOptions } from '../src/ports/agent.ts';
import { createIntegrationFixture } from '../scripts/e2e-fixtures.ts';
import { accessCookie, accessKey } from '../src/server/access.ts';
import { fakeComputer, fakeWorkspace } from './runtime-fixtures.ts';

type Call = (tool: string, args: Record<string, unknown>) => Promise<string>;
type Act = (call: Call, options: AgentSessionOptions) => Promise<string | void>;

test(
  'what an owner limits for a bot holds on the server',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 240_000 },
  async (t) => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
    const schema = `test_bot_extras_${suffix}`;
    const bossSchema = `test_bot_extras_boss_${suffix}`;
    const admin = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    t.after(async () => {
      await admin.query(
        `DROP SCHEMA IF EXISTS ${bossSchema} CASCADE; DROP SCHEMA ${schema} CASCADE`,
      );
      await admin.end();
    });
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set('options', `-c search_path=${schema}`);
    process.env.DATABASE_URL = url.href;
    process.env.PGBOSS_SCHEMA = bossSchema;
    const runtimeRoot = await mkdtemp(join(tmpdir(), 'nod-test-runtime-'));
    t.after(() => rm(runtimeRoot, { recursive: true, force: true }));
    process.env.NOD_DATA_ROOT = runtimeRoot;
    const { createApplication } = await import('../src/server/composition.ts');
    const { pool } = await import('../src/server/db.ts');
    const { dataRoot, port, ownerId } = await import('../src/server/config.ts');

    const acts = new Map<string, Act>();
    const seen = new Map<string, { data: any; owner: string; tools: string[]; text: string }>();
    const asked = new Set<string>();
    const checks: Array<Record<string, any>> = [];
    const executed: Array<{ action: string; accountId?: string }> = [];
    let mailReads = 0;
    const tool = (description: string) => ({
      description,
      parameters: { type: 'object', properties: {} },
    });
    const application = await createApplication(
      {
        agent: {
          async open(options) {
            let step = 0;
            const call: Call = async (name, args) => {
              const found = options.tools.find((item) => item.name === name);
              if (!found) return `No tool named ${name}.`;
              return found
                .execute(args)
                .then((result) =>
                  result.content.map((part) => ('text' in part ? part.text : '')).join('\n'),
                )
                .catch((error: Error) => `Refused: ${error.message}`);
            };
            return {
              resumed: false,
              abort() {},
              dispose() {},
              async prompt(text) {
                const line = text.split('Request data (JSON):\n')[1]?.split('\n')[0];
                const data = step++ === 0 && line ? JSON.parse(line) : undefined;
                if (data)
                  seen.set(options.turnId, {
                    data,
                    owner: options.ownerContext ?? '',
                    tools: options.tools.map(({ name }) => name),
                    text,
                  });
                const act = [...acts].find(([asked]) => data?.currentInstruction.includes(asked));
                const said = await act?.[1](call, options);
                options.onEvent({ type: 'final', text: said ?? (data ? 'Done.' : 'NO_REPLY') });
              },
            };
          },
          dispose() {},
        },
        computer: fakeComputer(),
        workspace: fakeWorkspace(),
        integrations: {
          ...createIntegrationFixture(`http://localhost:${port}`).provider,
          id: 'fixture',
          createSession: async () => ({
            id: randomUUID(),
            authorize: async () => assert.fail('No sign-in belongs in this test.'),
            search: async () => ({
              tools: {
                GMAIL_SEND_EMAIL: tool('Send an email.'),
                GMAIL_FETCH_EMAILS: tool('Read emails.'),
                GOOGLECALENDAR_EVENTS_LIST: tool('Read events.'),
              },
              suggestions: [
                { useCase: 'Mail', primaryToolSlugs: ['GMAIL_SEND_EMAIL'] },
                { useCase: 'Events', primaryToolSlugs: ['GOOGLECALENDAR_EVENTS_LIST'] },
              ],
            }),
            execute: async (action, _args, accountId) => {
              executed.push({ action, accountId });
              return { successful: true };
            },
          }),
          deleteSession: async () => {},
          jobMail: {
            list: async () => {
              mailReads++;
              return { ids: [], more: false };
            },
            read: async () => [],
          },
        },
        memoryCurator: {
          id: 'fixture',
          configured: true,
          curate: async ({ task, input }) => {
            if (task !== 'review') return {};
            if ('purpose' in input)
              return { text: 'Synthetic question?', question: 'Go on?', action: 'Go on' };
            if ('reply' in input)
              return {
                answer: input.reply === 'Yes' ? 'yes' : input.reply === 'No' ? 'no' : 'other',
              };
            const check = input as Record<string, any>;
            checks.push(check);
            const last = (check.userMessages ?? []).length - 1;
            if (/_(FETCH|LIST)_|_LIST$|_FETCH_/.test(check.action?.name))
              return { run: true, source: 'read' };
            return asked.has(check.userMessages?.[last]?.text)
              ? { run: true, source: `message:${last}` }
              : { run: false };
          },
        },
        speech: {
          id: 'fixture',
          configured: false,
          synthesize: async () => assert.fail('No speech belongs in this test.'),
        },
        keyStore: { id: 'fixture', configured: true, getKey: async () => Buffer.alloc(32, 7) },
        model: { provider: 'fixture', name: 'fixture', configured: true },
      },
      { channels: false, rateLimit: false },
    );
    const headers = {
      host: `localhost:${port}`,
      origin: `http://localhost:${port}`,
      cookie: `${accessCookie(port)}=${await accessKey(dataRoot)}`,
    };
    const request = (
      method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
      path: string,
      payload?: Record<string, unknown>,
    ) => application.app.inject({ method, url: path, headers, payload });
    const settled = async (id: string, status = 'succeeded') => {
      let turn: { status: string; error: string | null } | undefined;
      for (let attempt = 0; attempt < 500; attempt++) {
        turn = (await pool.query('SELECT status,error FROM turns WHERE id=$1', [id])).rows[0];
        if (turn?.status === status) return id;
        if (turn?.status === 'failed') break;
        await delay(20);
      }
      assert.fail(`The turn is ${turn?.status}, not ${status}: ${turn?.error}`);
    };
    const say = async (
      botId: string | undefined,
      text: string,
      act?: Act,
      { covers = false, status = 'succeeded', ...extra }: Record<string, any> = {},
    ) => {
      const instruction = act ? `${text} ${randomUUID()}` : text;
      if (act) acts.set(instruction, act);
      if (covers) asked.add(instruction);
      const response = await request('POST', '/api/messages', {
        text: instruction,
        ...(botId ? { botId } : {}),
        ...extra,
      });
      assert.equal(response.statusCode, 200, response.body);
      return settled(response.json().turnId, status);
    };
    const heard = async (
      botId: string | undefined,
      tool: string,
      args: Record<string, unknown>,
      options?: Record<string, unknown>,
    ) => {
      let result = '';
      const turnId = await say(
        botId,
        'Synthetic request',
        async (call) => void (result = await call(tool, args)),
        options,
      );
      return { result, turnId };
    };
    const addBot = async (name: string, uid: number, owner = ownerId) => {
      const id = randomUUID();
      await pool.query(
        "INSERT INTO bots(id,owner_id,name,job,model,uid) VALUES($1,$2,$3,'Synthetic job','{}',$4)",
        [id, owner, name, uid],
      );
      return id;
    };
    const limit = async (id: string, change: Record<string, unknown>) => {
      const response = await request('PATCH', `/api/bots/${id}`, change);
      assert.equal(response.statusCode, 200, response.body);
      return response.json();
    };
    const connect = async (slug: string, name: string) => {
      const id = randomUUID();
      await pool.query(
        `INSERT INTO app_connections(id,owner_id,slug,account_id,provider_id,account_name,account_email,account_checked_at)
         VALUES($1,$2,$3,$4,'fixture',$5,$6,now())`,
        [id, ownerId, slug, `${slug}-${name}`, name, `${name}@example.test`],
      );
      return id;
    };
    const sent = (account?: string) =>
      executed.filter(
        ({ action, accountId }) =>
          action === 'GMAIL_SEND_EMAIL' && (!account || accountId === account),
      ).length;
    const email = (connectionId: string) => ({
      action: 'GMAIL_SEND_EMAIL',
      args: {
        connectionId,
        recipient_email: 'reader@example.test',
        subject: 'Synthetic',
        body: 'Hi',
      },
    });
    const limitOf = async (id: string) =>
      (
        await pool.query('SELECT app_limit AS apps,skill_limit AS skills FROM bots WHERE id=$1', [
          id,
        ])
      ).rows[0];

    try {
      const [work, home, calendar] = [
        await connect('gmail', 'work'),
        await connect('gmail', 'home'),
        await connect('googlecalendar', 'events'),
      ];
      const scout = await addBot('Scout', 100_001);
      const other = await addBot('Other', 100_002);

      await t.test('an app outside the limit is refused, for that bot only', async () => {
        await limit(scout, { apps: ['googlecalendar'] });
        const refusal = /limited Scout to Google Calendar\. Gmail is not included/;
        const blocked = await heard(scout, 'apps', email(work), { covers: true });
        assert.match(blocked.result, refusal);
        assert.equal(sent(), 0);
        const search = await heard(scout, 'apps', {
          action: 'SEARCH_TOOLS',
          args: { query: 'mail and events' },
        });
        const found = JSON.parse(/\{.*\}/s.exec(search.result)![0]);
        assert.deepEqual(Object.keys(found.tools), ['GOOGLECALENDAR_EVENTS_LIST']);
        assert.deepEqual(
          found.accounts.map((account: { connectionId: string }) => account.connectionId),
          [calendar],
        );
        assert.equal(found.suggestions.length, 1);
        assert.match(
          (
            await heard(scout, 'apps', {
              action: 'SEARCH_TOOLS',
              args: { query: 'mail', connectionId: work },
            })
          ).result,
          refusal,
        );
        const listed = await heard(scout, 'manage_apps', { action: 'list' });
        assert.match(listed.result, /googlecalendar/);
        assert.doesNotMatch(listed.result, /gmail/);
        assert.match(
          (await heard(scout, 'manage_apps', { action: 'connect', service: 'gmail' })).result,
          /limited Scout to Google Calendar, so it can't connect gmail/,
        );
        const context = seen.get(blocked.turnId)!;
        assert.doesNotMatch(context.owner, /gmail/);
        assert.match(context.text, /The owner limited which connected apps this bot may use/);
        for (const free of [undefined, other]) {
          const before = sent();
          await heard(free, 'apps', email(work), { covers: true });
          assert.equal(sent(), before + 1);
        }
      });

      await t.test('one account of an app can be allowed without the others', async () => {
        await limit(scout, { apps: [home] });
        const before = sent();
        assert.match(
          (await heard(scout, 'apps', email(work), { covers: true })).result,
          new RegExp(`limited Scout to some Gmail accounts\\. Use connectionId ${home}`),
        );
        assert.equal(sent(), before);
        await heard(scout, 'apps', email(home), { covers: true });
        assert.equal(sent('gmail-home'), 1);
      });

      await t.test('a yes to a held action does nothing once the app is off limits', async () => {
        await limit(scout, { apps: null });
        const before = sent();
        const { turnId } = await heard(scout, 'apps', email(work), { status: 'waiting' });
        const held = (await pool.query('SELECT * FROM approvals WHERE turn_id=$1', [turnId]))
          .rows[0];
        assert.equal(held.status, 'pending');
        await limit(scout, { apps: [] });
        await say(scout, 'Yes', undefined, { replyToMessageId: held.confirmation_message_id });
        const after = (await pool.query('SELECT * FROM approvals WHERE id=$1', [held.id])).rows[0];
        assert.equal(after.status, 'expired');
        assert.match(JSON.stringify(after.result), /limited Scout to no connected apps/);
        assert.equal(sent(), before);
      });

      await t.test('the jobs tool reads no mail for a bot without that Gmail account', async () => {
        await pool.query(
          'INSERT INTO job_profile(owner_id,mail_account) VALUES($1,$2) ON CONFLICT(owner_id) DO UPDATE SET mail_account=EXCLUDED.mail_account',
          [ownerId, work],
        );
        await limit(scout, { apps: ['googlecalendar'] });
        const blocked = await heard(scout, 'jobs', { action: 'match_mail' });
        assert.match(blocked.result, /limited Scout to Google Calendar/);
        assert.equal(mailReads, 0);
        await heard(other, 'jobs', { action: 'match_mail' });
        assert.equal(mailReads, 1);
      });

      await t.test('a skill outside the limit can be neither read nor used', async () => {
        for (const title of ['Kept flow', 'Other flow'])
          assert.equal(
            (
              await request('POST', '/api/memory/skills', {
                title,
                description: `Use when testing ${title}.`,
                body: `Steps of ${title}.`,
              })
            ).statusCode,
            200,
          );
        await limit(scout, { apps: null, skills: ['kept-flow', 'research'] });
        const read = (name: string) => heard(scout, 'skills', { action: 'read', name });
        const refusal = /limited Scout to these skills: kept-flow, research/;
        assert.match((await read('other-flow')).result, refusal);
        assert.match((await read('job-search')).result, refusal);
        for (const [name, content] of [
          ['kept-flow', /Steps of Kept flow/],
          ['research', /# Research/],
          ['nod', /# Nod/],
        ] as const)
          assert.match((await read(name)).result, content);
        assert.match(
          (
            await heard(scout, 'skills', {
              action: 'save',
              name: 'other-flow',
              description: 'Use when testing.',
              body: 'Changed.',
            })
          ).result,
          refusal,
        );
        const { turnId, result } = await heard(scout, 'jobs', { action: 'setup_status' });
        assert.equal(result, 'No tool named jobs.');
        const context = seen.get(turnId)!;
        assert.equal(context.tools.includes('jobs'), false);
        assert.equal(context.tools.includes('nod'), true);
        assert.match(context.owner, /kept-flow/);
        assert.doesNotMatch(context.owner, /other-flow/);
        const free = seen.get((await heard(other, 'skills', { action: 'list' })).turnId)!;
        assert.equal(free.tools.includes('jobs'), true);
        assert.match(free.owner, /other-flow/);
      });

      await t.test(
        'only the owner’s words or yes change a limit, and they see the change',
        async () => {
          await limit(scout, { apps: ['googlecalendar'], skills: null });
          const widen = { action: 'update', id: scout, apps: null };
          const { turnId } = await heard(scout, 'bot', widen, { status: 'waiting' });
          const question = (
            await pool.query(
              `SELECT m.id,m.text FROM approvals a JOIN messages m ON m.id=a.confirmation_message_id
             WHERE a.turn_id=$1 AND a.action='NOD_bot_update' AND a.status='pending'`,
              [turnId],
            )
          ).rows[0];
          assert.match(question.text, /\*\*Scout\*\*/);
          assert.match(question.text, /Apps: all connected apps\. Now: Google Calendar\./);
          assert.deepEqual(checks.at(-1)!.action.arguments.limits, {
            apps: { mayUse: 'all connected apps', mayUseNow: 'Google Calendar' },
          });
          await say(scout, 'No', undefined, { replyToMessageId: question.id });
          assert.deepEqual((await limitOf(scout)).apps, ['googlecalendar']);
          assert.match(
            (await heard(scout, 'bot', { ...widen, job: 'Read mail' }, { covers: true })).result,
            /in an update of its own/,
          );
          assert.match(
            (await heard(scout, 'bot', { ...widen, apps: ['nonsense'] }, { covers: true })).result,
            /Not a connected app or account: nonsense\. Choose from: gmail, googlecalendar\./,
          );
          assert.deepEqual((await limitOf(scout)).apps, ['googlecalendar']);
          await heard(undefined, 'bot', { ...widen, apps: ['gmail', 'gmail'] }, { covers: true });
          assert.deepEqual((await limitOf(scout)).apps, ['gmail']);
        },
      );

      await t.test('a schedule that follows a limited bot keeps its limit', async () => {
        await limit(scout, { apps: ['googlecalendar'] });
        const run = async (follows: string | null) => {
          const prompt = `Synthetic run ${randomUUID()}`;
          let result = '';
          acts.set(prompt, async (call) => void (result = await call('apps', email(work))));
          const saved = await request('POST', '/api/schedules', {
            title: 'Synthetic run',
            prompt,
            kind: 'recurring',
            cron: '0 9 * * *',
            timeZone: 'UTC',
          });
          assert.equal(saved.statusCode, 200, saved.body);
          await pool.query('ALTER TABLE schedules ADD COLUMN IF NOT EXISTS guide_bot_id uuid');
          await pool.query('UPDATE schedules SET guide_bot_id=$2 WHERE id=$1', [
            saved.json().id,
            follows,
          ]);
          const started = await request('POST', `/api/schedules/${saved.json().id}/run`, {
            requestId: randomUUID(),
            expectedRevision: saved.json().revision,
          });
          assert.equal(started.statusCode, 200, started.body);
          await settled(started.json().turnId, follows ? 'succeeded' : 'waiting');
          return result;
        };
        assert.match(await run(scout), /limited Scout to Google Calendar/);
        assert.doesNotMatch(await run(null), /limited Scout/);
      });

      await t.test('limits stay with their owner', async () => {
        const foreign = await addBot('Foreign', 100_003, 'another-owner');
        assert.equal(
          (await request('PATCH', `/api/bots/${foreign}`, { apps: [] })).statusCode,
          404,
        );
        assert.deepEqual(await limitOf(foreign), { apps: null, skills: null });
        const { cookie: _cookie, ...anyone } = headers;
        const refused = await application.app.inject({
          method: 'GET',
          url: '/api/bots/choices',
          headers: anyone,
        });
        assert.notEqual(refused.statusCode, 200);
        const choices = (await request('GET', '/api/bots/choices')).json();
        assert.deepEqual(
          choices.apps.map((app: { slug: string; accounts: unknown[] }) => [
            app.slug,
            app.accounts.length,
          ]),
          [
            ['gmail', 2],
            ['googlecalendar', 1],
          ],
        );
      });
    } finally {
      await application.app.close();
      await pool.end();
    }
  },
);
