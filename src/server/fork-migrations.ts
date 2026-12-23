import type { Pool, PoolClient } from 'pg';
import { avatarUpload, botJobLimit, botName, botNameLimit } from '../shared/bot-profile.ts';
import { isMessageReaction } from '../shared/emoji.ts';
import type { ModelSelection } from '../shared/models.ts';
import { transaction } from './transaction.ts';

export const pageTables = `
  CREATE TABLE IF NOT EXISTS pages (
    id uuid PRIMARY KEY, owner_id text NOT NULL, title text NOT NULL, artifact_id uuid NOT NULL,
    revision integer NOT NULL DEFAULT 1, session_id uuid, schedule_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
    archived_at timestamptz
  );
  CREATE TABLE IF NOT EXISTS page_versions (
    owner_id text NOT NULL, page_id uuid NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
    revision integer NOT NULL, artifact_id uuid NOT NULL, digest text NOT NULL,
    session_id uuid, schedule_id uuid, created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (page_id,revision)
  );
`;

const roomTables = `
  CREATE TABLE IF NOT EXISTS bot_rooms (
    id uuid PRIMARY KEY, owner_id text NOT NULL, name text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(), stopped_at timestamptz, archived_at timestamptz
  );
  CREATE TABLE IF NOT EXISTS bot_room_members (
    session_id uuid PRIMARY KEY, owner_id text NOT NULL,
    room_id uuid NOT NULL REFERENCES bot_rooms(id) ON DELETE CASCADE,
    bot_id uuid, position integer NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
    removed_at timestamptz
  );
  CREATE UNIQUE INDEX IF NOT EXISTS bot_room_members_bot ON bot_room_members(room_id,COALESCE(bot_id,room_id));
  CREATE TABLE IF NOT EXISTS bot_room_queue (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, owner_id text NOT NULL,
    room_id uuid NOT NULL REFERENCES bot_rooms(id) ON DELETE CASCADE,
    root_id uuid NOT NULL REFERENCES turns(id) ON DELETE CASCADE,
    session_id uuid NOT NULL REFERENCES bot_room_members(session_id) ON DELETE CASCADE,
    hop boolean NOT NULL DEFAULT false, UNIQUE (root_id,session_id)
  );
  ALTER TABLE turns ADD COLUMN IF NOT EXISTS bot_room_id uuid;
  CREATE INDEX IF NOT EXISTS turns_bot_room ON turns(bot_room_id,created_at) WHERE bot_room_id IS NOT NULL;
  CREATE OR REPLACE FUNCTION turns_bot_room() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE room uuid; member uuid; BEGIN
    SELECT s.room_id,s.bot_id INTO room,member FROM bot_room_members s
      WHERE s.session_id=NEW.session_id AND s.owner_id=NEW.owner_id;
    IF FOUND THEN NEW.bot_room_id := room; NEW.bot_id := member; END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS turns_session_bot_room ON turns;
  CREATE TRIGGER turns_session_bot_room BEFORE INSERT ON turns FOR EACH ROW EXECUTE FUNCTION turns_bot_room();
  CREATE OR REPLACE FUNCTION messages_bot_room() RETURNS trigger LANGUAGE plpgsql AS $$
  DECLARE room uuid; member uuid; BEGIN
    IF NEW.turn_id IS NULL THEN RETURN NEW; END IF;
    SELECT u.bot_room_id,u.bot_id INTO room,member FROM turns u WHERE u.id=NEW.turn_id AND u.owner_id=NEW.owner_id;
    IF room IS NOT NULL THEN
      NEW.bot_id := room;
      IF NEW.role='assistant' THEN NEW.speaker_bot_id := member; END IF;
    END IF;
    RETURN NEW;
  END $$;
  DROP TRIGGER IF EXISTS messages_bot_room ON messages;
  CREATE TRIGGER messages_bot_room BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION messages_bot_room();
`;

type Client = Pick<PoolClient, 'query'>;

interface AgentRow {
  id: string;
  name: string;
  description: string;
  instructions: string;
  emoji: string | null;
  image_id: string | null;
  image_type: string | null;
  model: ModelSelection | null;
  created_at: Date;
}

async function present(client: Client, ...tables: string[]) {
  const { rows } = await client.query<{ ready: boolean }>(
    'SELECT bool_and(to_regclass(name) IS NOT NULL) AS ready FROM unnest($1::text[]) name',
    [tables],
  );
  return rows[0]?.ready === true;
}

function shortName(value: string, taken: Set<string>) {
  const base = botName(Array.from(value).slice(0, botNameLimit).join('')) ?? 'Bot';
  for (let count = 1; ; count++) {
    const suffix = count === 1 ? '' : ` ${count}`;
    const name = `${base.slice(0, botNameLimit - suffix.length).trimEnd()}${suffix}`;
    if (!taken.has(name.toLowerCase())) return name;
  }
}

function jobAndInstructions(agent: AgentRow) {
  const purpose = agent.description.trim();
  const fits = purpose.length <= botJobLimit;
  return {
    job: fits ? purpose : `${purpose.slice(0, botJobLimit - 1).trimEnd()}…`,
    instructions: [fits ? '' : purpose, agent.instructions.trim()].filter(Boolean).join('\n\n'),
  };
}

function avatarOf(agent: AgentRow) {
  if (agent.image_id && /^image\/(?:png|jpeg|webp)$/.test(agent.image_type ?? '')) {
    const avatar = `/api/artifacts/${agent.image_id}`;
    if (avatarUpload(avatar)) return avatar;
  }
  return isMessageReaction(agent.emoji) ? agent.emoji : '';
}

async function carryLimits(client: Client, ownerId: string, id?: string) {
  const list = (name: string) =>
    `NULLIF(ARRAY(SELECT jsonb_array_elements_text(COALESCE(to_jsonb(a)->'${name}','[]'))),'{}')`;
  await client.query(
    `UPDATE bots b SET app_limit=${list('apps')},skill_limit=${list('skills')}
     FROM agents a WHERE a.id=b.id AND a.owner_id=b.owner_id AND b.owner_id=$1 AND ($2::uuid IS NULL OR b.id=$2)`,
    [ownerId, id ?? null],
  );
}

export async function migrateAgents(pool: Pool, ownerId: string) {
  return transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('fork-agents:'||$1,0))", [
      ownerId,
    ]);
    if (await present(client, 'room_members')) {
      await client.query('DROP TRIGGER IF EXISTS turns_session_room ON turns');
    }
    if (!(await present(client, 'agents', 'agent_chats', 'tasks', 'bots'))) return 0;
    await client.query('ALTER TABLE tasks ADD COLUMN IF NOT EXISTS bot_id uuid');
    const agents = (
      await client.query<AgentRow>(
        `SELECT a.id,a.name,a.description,a.instructions,to_jsonb(a)->>'emoji' AS emoji,
           f.id AS image_id,f.mime_type AS image_type,t.model,a.created_at
         FROM agents a LEFT JOIN tasks t ON t.id=a.chat_id AND t.owner_id=a.owner_id
         LEFT JOIN artifacts f ON f.id::text=to_jsonb(a)->>'image_id' AND f.owner_id=a.owner_id
           AND f.deleting_at IS NULL
         WHERE a.owner_id=$1 AND NOT EXISTS (SELECT 1 FROM bots b WHERE b.id=a.id)
         ORDER BY a.created_at,a.id`,
        [ownerId],
      )
    ).rows;
    if (!agents.length) return 0;
    const settings = (await present(client, 'model_settings'))
      ? (
          await client.query<{ selection: ModelSelection | null }>(
            'SELECT selection FROM model_settings WHERE owner_id=$1',
            [ownerId],
          )
        ).rows[0]
      : undefined;
    const taken = new Set([
      'nod',
      ...(
        await client.query<{ name: string }>(
          'SELECT name FROM bots WHERE owner_id=$1 AND archived_at IS NULL',
          [ownerId],
        )
      ).rows.map((row) => row.name.toLowerCase()),
    ]);
    const schedules = await present(client, 'agent_schedules', 'schedules');
    if (schedules)
      await client.query('ALTER TABLE schedules ADD COLUMN IF NOT EXISTS guide_bot_id uuid');
    const rooms = await present(client, 'rooms');
    const topics = await present(client, 'channel_topics');
    let moved = 0;
    for (const agent of agents) {
      const model = agent.model ?? settings?.selection;
      if (!model) continue;
      const name = shortName(agent.name, taken);
      taken.add(name.toLowerCase());
      const { job, instructions } = jobAndInstructions(agent);
      const avatar = avatarOf(agent);
      await client.query(
        `INSERT INTO bots(id,owner_id,name,job,instructions,avatar,model,created_at,uid)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,(SELECT COALESCE(max(uid),99999)+1 FROM bots WHERE owner_id=$2))`,
        [
          agent.id,
          ownerId,
          name,
          job,
          instructions,
          avatar,
          JSON.stringify(model),
          agent.created_at,
        ],
      );
      await carryLimits(client, ownerId, agent.id);
      const image = avatarUpload(avatar);
      if (image)
        await client.query('UPDATE artifacts SET expires_at=NULL WHERE id=$1 AND owner_id=$2', [
          image,
          ownerId,
        ]);
      const chats = (
        await client.query<{ id: string }>(
          `SELECT t.id FROM agent_chats c JOIN tasks t ON t.id=c.chat_id AND t.owner_id=c.owner_id
           WHERE c.owner_id=$1 AND c.agent_id=$2${rooms ? ' AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r.id=c.chat_id)' : ''}`,
          [ownerId, agent.id],
        )
      ).rows.map((row) => row.id);
      await client.query(
        'UPDATE tasks SET bot_id=$3 WHERE owner_id=$1 AND id=ANY($2::uuid[]) AND bot_id IS NULL',
        [ownerId, chats, agent.id],
      );
      await client.query(
        `UPDATE messages m SET bot_id=$3 FROM turns u
         WHERE u.owner_id=$1 AND (u.session_id=ANY($2::uuid[]) OR u.task_id=ANY($2::uuid[]))
           AND m.owner_id=u.owner_id AND m.turn_id=u.id AND m.bot_id IS NULL`,
        [ownerId, chats, agent.id],
      );
      await client.query(
        `UPDATE turns SET bot_id=$3 WHERE owner_id=$1 AND bot_id IS NULL
           AND (session_id=ANY($2::uuid[]) OR task_id=ANY($2::uuid[]))`,
        [ownerId, chats, agent.id],
      );
      if (topics)
        await client.query(
          'DELETE FROM channel_topics WHERE owner_id=$1 AND task_id=ANY($2::uuid[])',
          [ownerId, chats],
        );
      if (schedules)
        await client.query(
          `UPDATE schedules s SET guide_bot_id=$2,
             model=CASE WHEN s.model IS NULL AND l.use_agent_model THEN $3::jsonb ELSE s.model END
           FROM agent_schedules l
           WHERE l.owner_id=$1 AND l.agent_id=$2 AND s.id=l.schedule_id AND s.owner_id=l.owner_id`,
          [ownerId, agent.id, agent.model ? JSON.stringify(agent.model) : null],
        );
      moved++;
    }
    return moved;
  }, pool);
}

export async function extendBots(pool: Pool, ownerId: string) {
  return transaction(async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('fork-bots',0))");
    const known = await client.query(
      "SELECT 1 FROM pg_attribute WHERE attrelid='bots'::regclass AND attname='app_limit' AND NOT attisdropped",
    );
    await client.query(`ALTER TABLE bots ADD COLUMN IF NOT EXISTS app_limit text[],
      ADD COLUMN IF NOT EXISTS skill_limit text[],
      ADD COLUMN IF NOT EXISTS memory_mode text NOT NULL DEFAULT 'shared'
        CHECK (memory_mode IN ('shared','private','separate'))`);
    await client.query(roomTables);
    if (!known.rowCount && (await present(client, 'agents'))) await carryLimits(client, ownerId);
  }, pool);
}

export async function migratePages(pool: Pool, ownerId: string) {
  return transaction(async (client) => {
    if (!(await present(client, 'pages', 'page_versions', 'artifacts'))) return 0;
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended('fork-pages:'||$1,0))", [
      ownerId,
    ]);
    const { rowCount } = await client.query(
      `WITH versions AS (
         SELECT DISTINCT ON (v.artifact_id) v.artifact_id,v.page_id,v.revision,p.title
         FROM (SELECT owner_id,page_id,revision,artifact_id FROM page_versions
           UNION SELECT owner_id,id,revision,artifact_id FROM pages) v
         JOIN pages p ON p.id=v.page_id AND p.owner_id=v.owner_id
         WHERE v.owner_id=$1 ORDER BY v.artifact_id,v.revision DESC)
       UPDATE artifacts a SET artifact_group_id=v.page_id,artifact_version=v.revision,
         artifact_title=v.title,artifact_type='docs',expires_at=NULL
       FROM versions v
       WHERE a.id=v.artifact_id AND a.owner_id=$1 AND a.artifact_group_id IS NULL AND a.deleting_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM artifacts o WHERE o.owner_id=$1 AND o.artifact_group_id=v.page_id
           AND o.artifact_version>=v.revision)`,
      [ownerId],
    );
    return rowCount ?? 0;
  }, pool);
}
