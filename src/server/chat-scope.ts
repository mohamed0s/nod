import type { Pool, PoolClient } from 'pg';
import { turnRoomSql } from './bot-room-sql.ts';

type Database = Pick<Pool | PoolClient, 'query'>;

export interface Chat {
  id: string | null;
  title: string;
  bot?: string | null;
  reader?: string | null;
}

export const turnChatSql = (turn: string) =>
  `(CASE WHEN ${turn}.bot_id IS NULL AND ${turn}.session_id<>${turn}.thread_id THEN COALESCE(
    (SELECT k.id FROM tasks k WHERE k.id=${turn}.task_id AND k.owner_id=${turn}.owner_id),
    (SELECT k.id FROM tasks k WHERE k.id=${turn}.session_id AND k.session_id=k.id AND k.owner_id=${turn}.owner_id)) END)`;

export const inChatSql = (turn: string, chat: string) =>
  `((${turn}.task_id=${chat}::uuid OR ${turn}.session_id=${chat}::uuid) AND ${turnChatSql(turn)}=${chat}::uuid)`;

export const messageChatSql = (message: string) =>
  `(SELECT ${turnChatSql('w')} FROM turns w WHERE w.id=${message}.turn_id AND w.owner_id=${message}.owner_id)`;

export const chatNameSql = (chat: string, owner: string, main = "'Main'") =>
  `COALESCE((SELECT k.title FROM tasks k WHERE k.id=${chat} AND k.owner_id=${owner}),${main})`;

export async function chatsReady(db: Database) {
  return Boolean((await db.query("SELECT to_regclass('tasks') AS name")).rows[0]?.name);
}

export async function taskChat(
  db: Database,
  ownerId: string,
  turnId: string | undefined,
): Promise<Chat | undefined> {
  if (!turnId || !(await chatsReady(db))) return undefined;
  const row = (
    await db.query<{ id: string | null; title: string; bot: string | null; reader: string | null }>(
      `SELECT c.id,c.bot_id AS bot,c.reader,${chatNameSql('c.id', 'c.owner_id')} AS title
       FROM (SELECT ${turnChatSql('u')} AS id,u.owner_id,${turnRoomSql('u')} AS bot_id,u.bot_id AS reader FROM turns u WHERE u.id=$1 AND u.owner_id=$2) c`,
      [turnId, ownerId],
    )
  ).rows[0];
  return row ? { id: row.id, title: row.title, bot: row.bot, reader: row.reader } : undefined;
}

const sentIds = `cardinality(o.provider_message_ids)>0
  AND NOT EXISTS (SELECT 1 FROM unnest(o.provider_message_ids) p WHERE p !~ '^-?[0-9]+:[0-9]+$')`;
const sentNumber = (pick: 'min' | 'max') =>
  `(SELECT ${pick}(split_part(p,':',2)::bigint) FROM unnest(o.provider_message_ids) p)`;

export const sentBefore = (time: string, number: string) =>
  `(CASE WHEN ${number}::bigint IS NOT NULL AND ${sentIds} THEN ${sentNumber('max')}<${number}::bigint
    ELSE o.updated_at<=${time} END)`;

export const maybeSentBefore = (time: string, number: string) =>
  `(o.state IN ('sending','uncertain') OR (o.state='sent' AND NOT ${sentBefore(time, number)}
    AND CASE WHEN ${number}::bigint IS NOT NULL AND ${sentIds} THEN ${sentNumber('min')}<${number}::bigint
      ELSE o.updated_at<=${time}+interval '1 minute' END))`;
