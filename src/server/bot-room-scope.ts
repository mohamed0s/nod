import type { Pool, PoolClient } from 'pg';
import { addressed, namesSomeone } from '../shared/bot-rooms.ts';
import { presentationSchema, presentationText } from '../shared/presentation.ts';
import { openRoomSql } from './bot-room-sql.ts';
import type { OwnerInput, OwnerInstructions } from './owner-instructions.ts';
import type { TrustWords } from './trust-basis.ts';

type Database = Pick<Pool | PoolClient, 'query'>;

export async function openRoom(db: Database, ownerId: string, id: string) {
  return Boolean(
    (await db.query(`SELECT 1 WHERE ${openRoomSql('$1::uuid', '$2')}`, [id, ownerId])).rowCount,
  );
}

export async function roomOf(db: Database, ownerId: string, turnId: string) {
  return (
    await db.query<{ id: string; session_id: string }>(
      'SELECT bot_room_id AS id,session_id FROM turns WHERE id=$1 AND owner_id=$2 AND bot_room_id IS NOT NULL',
      [turnId, ownerId],
    )
  ).rows[0];
}

export async function clearRoomQueue(
  db: Database,
  ownerId: string,
  { all = false, botId }: { all?: boolean; botId?: string | null },
) {
  if (!all && !botId) return;
  await db.query(
    'UPDATE bot_rooms SET stopped_at=clock_timestamp() WHERE owner_id=$1 AND ($2 OR id=$3)',
    [ownerId, all, botId ?? null],
  );
  await db.query(
    `DELETE FROM bot_room_queue q WHERE q.owner_id=$1 AND ($2 OR q.room_id=$3
       OR q.session_id IN (SELECT s.session_id FROM bot_room_members s WHERE s.owner_id=$1 AND s.bot_id=$3))`,
    [ownerId, all, botId ?? null],
  );
}

export interface Seat {
  sessionId: string;
  botId: string | null;
  name: string;
  job: string;
}

export async function roomSeats(db: Database, ownerId: string, roomId: string) {
  return (
    await db.query<Seat>(
      `SELECT s.session_id AS "sessionId",s.bot_id AS "botId",COALESCE(b.name,'Nod') AS name,COALESCE(b.job,'') AS job
       FROM bot_room_members s LEFT JOIN bots b ON b.id=s.bot_id AND b.owner_id=s.owner_id
       WHERE s.owner_id=$1 AND s.room_id=$2 AND s.removed_at IS NULL
         AND (s.bot_id IS NULL OR (b.id IS NOT NULL AND b.archived_at IS NULL))
       ORDER BY s.position,s.session_id`,
      [ownerId, roomId],
    )
  ).rows;
}

export async function answersSeat(
  db: Database,
  ownerId: string,
  turnId: string,
  text: string,
  reply: boolean,
) {
  const room = await roomOf(db, ownerId, turnId);
  if (!room) return true;
  const seats = await roomSeats(db, ownerId, room.id);
  const named = addressed(text, seats, reply ? 'reply' : 'message');
  return named.length
    ? named.every(({ sessionId }) => sessionId === room.session_id)
    : !namesSomeone(text);
}

export async function answersReply(
  db: Database,
  ownerId: string,
  messageId: string | undefined,
  text: string,
) {
  const asked = (
    await db.query<{ turn_id: string }>(
      'SELECT turn_id FROM messages WHERE id=$1 AND owner_id=$2 AND turn_id IS NOT NULL',
      [messageId ?? null, ownerId],
    )
  ).rows[0];
  return Boolean(asked) && answersSeat(db, ownerId, asked!.turn_id, text, true);
}

export async function roomOwnerWords(
  db: Database,
  ownerId: string,
  threadId: string,
  requestIds: string[],
  excerpt: (text: string, limit: number) => string,
  turnId?: string,
) {
  const room = turnId && (await roomOf(db, ownerId, turnId));
  if (!room) return undefined;
  const { rows } = await db.query<{
    id: string;
    text: string;
    created_at: Date;
    answer: boolean;
    reply_id: string | null;
    reply_text: string | null;
    reply_presentation: unknown;
  }>(
    `SELECT m.id,m.text,m.created_at,r.id AS reply_id,r.text AS reply_text,r.presentation AS reply_presentation,
       EXISTS (SELECT 1 FROM approvals p JOIN turns e ON e.id=p.execution_turn_id AND e.owner_id=p.owner_id
         WHERE p.owner_id=$1 AND e.message_id=m.id) AS answer
     FROM messages m LEFT JOIN LATERAL (
       SELECT a.id,a.text,a.presentation,t.session_id,t.withdrawn FROM messages a
       LEFT JOIN turns t ON t.id=a.turn_id AND t.owner_id=a.owner_id
       WHERE a.owner_id=$1 AND a.thread_id=$2 AND a.bot_id=$4 AND a.role='assistant' AND a.hidden_at IS NULL
         AND (a.text<>'' OR a.presentation IS NOT NULL)
         AND CASE WHEN m.reply_to_message_id IS NOT NULL THEN a.id=m.reply_to_message_id
           ELSE (a.created_at,a.id)<(m.created_at,m.id) AND a.created_at>m.created_at-interval '24 hours' END
       ORDER BY a.created_at DESC,a.id DESC LIMIT 1) r ON r.session_id=$5 AND NOT r.withdrawn
     WHERE m.owner_id=$1 AND m.thread_id=$2 AND m.bot_id=$4 AND m.role='user' AND m.text<>''
       AND m.hidden_at IS NULL AND m.approval_answer IS NULL
       AND (m.id=ANY($3::uuid[]) OR m.created_at>now()-interval '24 hours')
       AND EXISTS (SELECT 1 FROM turns o WHERE o.owner_id=$1 AND o.session_id=$5 AND o.message_id=m.id AND NOT o.withdrawn)
     ORDER BY m.created_at DESC,m.id DESC LIMIT 20`,
    [ownerId, threadId, requestIds, room.id, room.session_id],
  );
  const messages = rows.reverse().map((row) => {
    const visual = row.reply_id ? presentationSchema.safeParse(row.reply_presentation) : undefined;
    const reply = [row.reply_text ?? '', visual?.success ? presentationText(visual.data) : '']
      .filter(Boolean)
      .join('\n\n');
    return {
      id: row.id,
      at: row.created_at.toISOString(),
      text: row.text,
      answer: row.answer,
      ...(row.reply_id && reply ? { replyTo: { id: row.reply_id, text: reply } } : {}),
    } satisfies OwnerInput & { answer: boolean };
  });
  return {
    words: {
      userMessages: messages.map(({ replyTo, answer, ...message }) => ({
        ...message,
        ...(answer ? { canAuthorize: false } : {}),
        ...(replyTo ? { replyTo: excerpt(replyTo.text, 2000) } : {}),
      })),
    } satisfies TrustWords,
    evidence: (messageId?: string): OwnerInstructions => ({
      messages: messages
        .filter((message) => !message.answer && message.id === messageId)
        .map(({ answer: _answer, ...message }) => message),
    }),
  };
}
