import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { BotMemory } from '../shared/bot-limits.ts';
import type { Schedule, Task } from '../shared/contracts.ts';
import { scheduleLabel } from '../shared/schedule-timing.ts';
import { freeSlug, pathOf, type Tree } from './memory-tree.ts';

type Note = { bot?: string };
export type Reader = string | null;
type Private = { name: string; mode: Exclude<BotMemory, 'shared'>; removed: boolean };
export type Privacy = ReadonlyMap<string, Private>;

const modeOf = (bot: string) => `COALESCE(to_jsonb(${bot})->>'memory_mode','shared')`;

export async function privateBots(
  db: Pick<Pool | PoolClient, 'query'>,
  ownerId: string,
): Promise<Privacy> {
  const { rows } = await db.query<Private & { id: string }>(
    `SELECT b.id,b.name,${modeOf('b')} AS mode,b.archived_at IS NOT NULL AS removed FROM bots b
     WHERE b.owner_id=$1 AND ${modeOf('b')}<>'shared' ORDER BY b.id`,
    [ownerId],
  );
  return new Map(rows.map(({ id, ...bot }) => [id, bot]));
}

export function readableChatSql(row: string, reader: Reader, chat = reader) {
  const id = (value: Reader) =>
    value === null ? 'NULL::uuid' : `'${z.uuid().parse(value)}'::uuid`;
  const me = id(reader);
  return `(${row}.bot_id IS NOT DISTINCT FROM ${id(chat)} OR ${row}.bot_id IS NOT DISTINCT FROM ${me} OR NOT EXISTS (SELECT 1 FROM bots pb WHERE pb.owner_id=${row}.owner_id
    AND ((pb.id=${row}.bot_id AND ${modeOf('pb')}<>'shared') OR (pb.id=${me} AND ${modeOf('pb')}='separate'))))`;
}

export const closedMemorySql = (owner: string) =>
  `EXISTS (SELECT 1 FROM bots cb WHERE cb.owner_id=${owner} AND ${modeOf('cb')}<>'shared')`;

export function visibleTree(tree: Tree, privacy: Privacy, reader: Reader): Tree {
  const readable = readableBy(privacy, reader);
  return {
    ...tree,
    entries: tree.entries.filter(readable),
    archive: tree.archive.filter(readable),
  };
}

export const readableBy =
  (privacy: Privacy, reader: Reader) =>
  ({ bot }: Note) =>
    (bot ?? null) === reader ||
    (!(bot && privacy.has(bot)) && !(reader && privacy.get(reader)?.mode === 'separate'));

export async function chatReader(
  db: Pick<Pool | PoolClient, 'query'>,
  ownerId: string,
  reader: Reader,
) {
  const readable = readableBy(await privateBots(db, ownerId), reader);
  return (bot: string | null | undefined) => readable({ bot: bot ?? undefined });
}

export const closedTitle = '(private)';

export const closedTask = (task: Task): Task => ({
  ...task,
  title: closedTitle,
  doneWhen: '',
  now: '',
  result: '',
  question: null,
  waitingFor: [],
  steps: [],
});

function closedName({ kind, cron, runAt, timeZone, createdAt }: Schedule) {
  const at = (value: string) =>
    new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'long',
      timeStyle: 'short',
      hourCycle: 'h23',
      timeZone,
    }).format(new Date(value));
  const label = scheduleLabel(cron ?? '');
  const when =
    kind === 'once' && runAt
      ? `once on ${at(runAt)}`
      : `${label.charAt(0).toLowerCase()}${label.slice(1)}${label === 'Custom timing' ? ` ${cron}` : ''}`;
  return `${closedTitle} ${when}${createdAt ? `, created ${at(createdAt)}` : ''}`;
}

export const closedSchedule = <T extends Schedule>(schedule: T): T => ({
  ...schedule,
  title: closedName(schedule),
  prompt: '',
  baselineObservation: null,
  lastRun: schedule.lastRun && {
    ...schedule.lastRun,
    title: closedTitle,
    error: null,
    observation: null,
    messagePreview: null,
    messageText: null,
  },
});

export function editWithin<T>(
  tree: Tree,
  open: (note: Note) => boolean,
  change: (tree: Tree) => T,
): T {
  const entries = tree.entries.filter((entry) => !open(entry));
  const archive = tree.archive.filter((entry) => !open(entry));
  if (!entries.length && !archive.length) return change(tree);
  tree.entries = tree.entries.filter(open);
  tree.archive = tree.archive.filter(open);
  tree.hidden = entries;
  try {
    return change(tree);
  } finally {
    const taken = new Set(entries.map(pathOf));
    tree.entries = tree.entries.map((entry) =>
      taken.has(pathOf(entry)) ? { ...entry, slug: freeSlug(tree, entry.area, entry.slug) } : entry,
    );
    delete tree.hidden;
    tree.entries = [...entries, ...tree.entries];
    tree.archive = [...archive, ...tree.archive];
  }
}

const learnsInto =
  (privacy: Privacy, reader: Reader) =>
  ({ bot }: Note) =>
    reader === null ? !(bot && privacy.has(bot)) : bot === reader;

export const audienceOf = (privacy: Privacy, note?: Note): Reader =>
  note?.bot && privacy.has(note.bot) ? note.bot : null;

export function learnWithin<T>(
  tree: Tree,
  privacy: Privacy,
  reader: Reader,
  change: (tree: Tree) => T,
) {
  return editWithin(tree, learnsInto(privacy, reader), change);
}

export function eachAudience(tree: Tree, privacy: Privacy, change: (tree: Tree) => unknown) {
  for (const reader of [null, ...privacy.keys()]) learnWithin(tree, privacy, reader, change);
}

export function byAudience<T extends { bot_id: string | null }>(privacy: Privacy, messages: T[]) {
  const groups = new Map<Reader, T[]>();
  for (const message of messages) {
    const reader = audienceOf(privacy, { bot: message.bot_id ?? undefined });
    groups.set(reader, [...(groups.get(reader) ?? []), message]);
  }
  return [...groups].map(([reader, messages]) => ({ reader, messages }));
}
