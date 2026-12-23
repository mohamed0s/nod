import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import pg from 'pg';

const oldTables = `
  CREATE TABLE agents (
    id uuid PRIMARY KEY, owner_id text NOT NULL, name text NOT NULL,
    description text NOT NULL DEFAULT '', instructions text NOT NULL DEFAULT '',
    memory_mode text NOT NULL DEFAULT 'shared', chat_id uuid REFERENCES tasks(id) ON DELETE SET NULL,
    revision integer NOT NULL DEFAULT 1, created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(), apps text[] NOT NULL DEFAULT '{}',
    skills text[] NOT NULL DEFAULT '{}', emoji text NOT NULL DEFAULT '🤖', color text, image_id uuid
  );
  CREATE TABLE agent_chats (
    owner_id text NOT NULL, agent_id uuid NOT NULL, chat_id uuid NOT NULL, PRIMARY KEY (agent_id,chat_id)
  );
  CREATE TABLE agent_schedules (
    schedule_id uuid PRIMARY KEY REFERENCES schedules(id) ON DELETE CASCADE, owner_id text NOT NULL,
    agent_id uuid NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    use_agent_model boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE TABLE rooms (id uuid PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, owner_id text NOT NULL);
  CREATE TABLE room_members (session_id uuid PRIMARY KEY, owner_id text NOT NULL, room_id uuid NOT NULL);
  CREATE TABLE channel_topics (owner_id text NOT NULL, topic_id text NOT NULL, task_id uuid NOT NULL);
  CREATE FUNCTION turns_room() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$;
  CREATE TRIGGER turns_session_room BEFORE INSERT ON turns FOR EACH ROW EXECUTE FUNCTION turns_room();
`;

test(
  'the fork’s old agents become bots once, with their chats and schedules, and the old tables stay',
  { skip: !process.env.TEST_DATABASE_URL, timeout: 180_000 },
  async () => {
    const suffix = randomUUID().replaceAll('-', '').slice(0, 16);
    const schema = `test_fork_${suffix}`;
    const admin = new pg.Pool({ connectionString: process.env.TEST_DATABASE_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    const url = new URL(process.env.TEST_DATABASE_URL!);
    url.searchParams.set('options', `-c search_path=${schema}`);
    process.env.DATABASE_URL = url.href;
    process.env.PGBOSS_SCHEMA = `test_fork_boss_${suffix}`;
    const db = await import('../src/server/db.ts');
    const { ownerId } = await import('../src/server/config.ts');
    const { createTasks } = await import('../src/server/tasks.ts');
    const { extendBots, migrateAgents } = await import('../src/server/fork-migrations.ts');
    const one = async (sql: string, values: unknown[]) =>
      (await db.pool.query(sql, values)).rows[0];
    const model = (modelId: string) => ({ connectionId: randomUUID(), modelId, effort: 'medium' });
    const [chosen, usual] = [model('synthetic-strong'), model('synthetic-usual')];
    try {
      await db.initializeDatabase();
      await createTasks({ pool: db.pool, ownerId }).initialize();
      await db.pool.query(
        `CREATE TABLE schedules(id uuid PRIMARY KEY,owner_id text NOT NULL,title text NOT NULL,model jsonb);
         CREATE TABLE model_settings(owner_id text PRIMARY KEY,selection jsonb,routes jsonb NOT NULL DEFAULT '{}');
         ${oldTables}`,
      );
      const thread = randomUUID();
      await db.pool.query('INSERT INTO threads(id,owner_id) VALUES($1,$2)', [thread, ownerId]);
      const chat = async (session: string, own?: object) => {
        const [turn, message] = [randomUUID(), randomUUID()];
        await db.pool.query(
          "INSERT INTO turns(id,owner_id,thread_id,session_id,source,prompt,status) VALUES($1,$2,$3,$4,'user','synthetic','succeeded')",
          [turn, ownerId, thread, session],
        );
        if (session !== thread) {
          await db.pool.query(
            "INSERT INTO tasks(id,owner_id,turn_id,session_id,title,done_when,now_text,state,model) VALUES($1,$2,$3,$1,'Synthetic chat','','','done',$4)",
            [session, ownerId, turn, own ? JSON.stringify(own) : null],
          );
          await db.pool.query('UPDATE turns SET task_id=$1 WHERE id=$2', [session, turn]);
        }
        await db.pool.query(
          "INSERT INTO messages(id,owner_id,role,text,thread_id,turn_id) VALUES($1,$2,'assistant','synthetic reply',$3,$4)",
          [message, ownerId, thread, turn],
        );
        return { turn, message };
      };
      const [scoutChat, looseChat, roomChat] = [randomUUID(), randomUUID(), randomUUID()];
      const [mine, loose, main, room] = [
        await chat(scoutChat, chosen),
        await chat(looseChat),
        await chat(thread),
        await chat(roomChat),
      ];
      await db.pool.query('INSERT INTO rooms VALUES($1,$2)', [roomChat, ownerId]);
      for (const [topic, session] of [
        ['701', scoutChat],
        ['702', looseChat],
      ])
        await db.pool.query('INSERT INTO channel_topics VALUES($1,$2,$3)', [
          ownerId,
          topic,
          session,
        ]);
      const [scout, plain] = [randomUUID(), randomUUID()];
      const purpose = 'Finds synthetic listings every morning. '.repeat(3).trim();
      await db.pool.query(
        `INSERT INTO agents(id,owner_id,name,description,instructions,chat_id,emoji,created_at)
         VALUES($1,$3,'Synthetic listings scout number one',$4,'Keep answers short.',$5,'🔎',now()-interval '1 day'),
           ($2,$3,'Nod','','',NULL,'🤖',now())`,
        [scout, plain, ownerId, purpose, scoutChat],
      );
      for (const session of [scoutChat, roomChat])
        await db.pool.query('INSERT INTO agent_chats VALUES($1,$2,$3)', [ownerId, scout, session]);
      const [follows, keeps] = [randomUUID(), randomUUID()];
      for (const [id, own] of [
        [follows, true],
        [keeps, false],
      ] as const) {
        await db.pool.query("INSERT INTO schedules VALUES($1,$2,'Synthetic run',NULL)", [
          id,
          ownerId,
        ]);
        await db.pool.query('INSERT INTO agent_schedules VALUES($1,$2,$3,$4)', [
          id,
          ownerId,
          scout,
          own,
        ]);
      }

      const count = async () => (await one('SELECT count(*)::int AS n FROM bots', [])).n;
      const limits = async (id: string) =>
        one('SELECT app_limit,skill_limit FROM bots WHERE id=$1', [id]);
      await db.pool.query('ALTER TABLE bots DROP COLUMN app_limit, DROP COLUMN skill_limit');
      await db.pool.query("UPDATE agents SET apps='{gmail}' WHERE id=$1", [scout]);
      await db.pool.query("UPDATE agents SET skills='{weekly-report}' WHERE id=$1", [plain]);
      await db.pool.query('INSERT INTO model_settings(owner_id) VALUES($1)', [ownerId]);
      await db.initializeDatabase();
      assert.equal(await count(), 1);
      await db.pool.query('UPDATE model_settings SET selection=$2 WHERE owner_id=$1', [
        ownerId,
        JSON.stringify(usual),
      ]);
      await db.initializeDatabase();
      assert.equal(await count(), 2);
      assert.deepEqual(await limits(scout), { app_limit: ['gmail'], skill_limit: null });
      assert.deepEqual(await limits(plain), { app_limit: null, skill_limit: ['weekly-report'] });
      const bot = await one('SELECT * FROM bots WHERE id=$1', [scout]);
      assert.equal(bot.name, 'Synthetic listings scout');
      assert.equal(bot.avatar, '🔎');
      assert.equal(bot.job.length, 80);
      assert.equal(bot.instructions, `${purpose}\n\nKeep answers short.`);
      assert.deepEqual(bot.model, chosen);
      const second = await one('SELECT name,model FROM bots WHERE id=$1', [plain]);
      assert.deepEqual(second, { name: 'Nod 2', model: usual });
      const botOf = async (table: string, id: string) =>
        (await one(`SELECT bot_id FROM ${table} WHERE id=$1`, [id])).bot_id;
      assert.equal(await botOf('tasks', scoutChat), scout);
      assert.equal(await botOf('turns', mine.turn), scout);
      assert.equal(await botOf('messages', mine.message), scout);
      for (const other of [loose, main, room]) {
        assert.equal(await botOf('turns', other.turn), null);
        assert.equal(await botOf('messages', other.message), null);
      }
      assert.equal(await botOf('tasks', looseChat), null);
      assert.equal(await botOf('tasks', roomChat), null);
      assert.deepEqual((await db.pool.query('SELECT topic_id FROM channel_topics')).rows, [
        { topic_id: '702' },
      ]);
      const schedule = (id: string) => one('SELECT * FROM schedules WHERE id=$1', [id]);
      const named = { owner_id: ownerId, title: 'Synthetic run', guide_bot_id: scout };
      assert.deepEqual(await schedule(follows), { id: follows, ...named, model: chosen });
      assert.deepEqual(await schedule(keeps), { id: keeps, ...named, model: null });

      await db.pool.query('ALTER TABLE bots DROP COLUMN app_limit, DROP COLUMN skill_limit');
      await extendBots(db.pool, ownerId);
      assert.deepEqual(await limits(scout), { app_limit: ['gmail'], skill_limit: null });
      assert.deepEqual(await limits(plain), { app_limit: null, skill_limit: ['weekly-report'] });
      await db.pool.query('UPDATE bots SET app_limit=NULL WHERE id=$1', [scout]);
      await extendBots(db.pool, ownerId);
      assert.deepEqual(await limits(scout), { app_limit: null, skill_limit: null });

      await db.pool.query("UPDATE bots SET archived_at=now(),name='Gone' WHERE id=$1", [scout]);
      await db.pool.query('UPDATE schedules SET guide_bot_id=NULL WHERE id=$1', [keeps]);
      assert.equal(await migrateAgents(db.pool, ownerId), 0);
      assert.equal((await schedule(keeps)).guide_bot_id, null);
      assert.equal(await count(), 2);
      assert.equal((await one('SELECT count(*)::int AS n FROM agents', [])).n, 2);
      assert.equal((await one('SELECT count(*)::int AS n FROM agent_schedules', [])).n, 2);
      assert.equal(
        (
          await db.pool.query(
            "SELECT 1 FROM pg_trigger WHERE tgname='turns_session_room' AND tgrelid='turns'::regclass",
          )
        ).rowCount,
        0,
      );
    } finally {
      await db.pool.end();
      await admin.query(`DROP SCHEMA ${schema} CASCADE`);
      await admin.end();
    }
  },
);
