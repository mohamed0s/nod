import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { JobMap, JobTexts, TelegramChannels, TelegramPost } from '../ports/job-sources.ts';
import {
  jobPostingStatuses,
  jobSourceKinds,
  jobSwitchDefaults,
  jobSwitches,
  telegramChannel,
  type JobChannel,
  type JobPosting,
  type JobPostingsView,
  type JobSourceKind,
  type JobSourcesView,
  type JobSwitch,
} from '../shared/job-postings.ts';
import { untrustedBlock } from '../shared/untrusted.ts';
import { logFailure } from './failure-log.ts';
import { alertStates, type JobAlerts } from './job-alerts.ts';
import { applyOpen, ensureCompany, peopleLink } from './job-companies.ts';
import type { CareersPages, NewCareersPage } from './job-pages.ts';
import { mapSearches, titleFits } from './job-scan-filters.ts';
import { jobFingerprint, jobUrl, jobUrlKey, siteOf } from './job-urls.ts';
import {
  alertPostings,
  askedFor,
  clean,
  isoDate,
  scanHistoryPostings,
  telegramPostings,
  type JobCandidate,
} from './jobs-parsers.ts';
import {
  applyChatOf,
  failure,
  mostListed,
  parse,
  rootedIn,
  toolPosting,
  type Lineage,
  type Query,
  type TurnRef,
} from './jobs-shared.ts';
import { turnFile } from './turn-work.ts';

export const jobPostingTables = `
  CREATE TABLE IF NOT EXISTS job_postings (
    id uuid PRIMARY KEY, owner_id text NOT NULL, url_key text NOT NULL, url text NOT NULL, fingerprint text,
    title text NOT NULL, company text NOT NULL DEFAULT '', location text NOT NULL DEFAULT '',
    posted_at timestamptz, excerpt text NOT NULL DEFAULT '',
    score real CHECK (score IS NULL OR (score>=0 AND score<=5)), score_kind text CHECK (score_kind IN ('short','full')),
    summary text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','shortlisted','skipped','applied')),
    revision integer NOT NULL DEFAULT 0,
    first_seen_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS job_postings_url_key ON job_postings(owner_id,url_key);
  CREATE INDEX IF NOT EXISTS job_postings_fingerprint ON job_postings(owner_id,fingerprint) WHERE fingerprint IS NOT NULL;
  CREATE INDEX IF NOT EXISTS job_postings_list ON job_postings(owner_id,status,first_seen_at DESC);
  CREATE TABLE IF NOT EXISTS job_posting_links (
    owner_id text NOT NULL, url_key text NOT NULL,
    posting_id uuid NOT NULL REFERENCES job_postings(id) ON DELETE CASCADE,
    source text NOT NULL CHECK (source IN ('career-ops','telegram','email','web')),
    source_detail text NOT NULL DEFAULT '', url text NOT NULL,
    first_seen_at timestamptz NOT NULL DEFAULT now(), last_seen_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (owner_id,url_key)
  );
  CREATE INDEX IF NOT EXISTS job_posting_links_posting ON job_posting_links(posting_id);
  CREATE TABLE IF NOT EXISTS job_sources (
    id uuid PRIMARY KEY, owner_id text NOT NULL, kind text NOT NULL CHECK (kind IN ('telegram','switch')),
    name text NOT NULL, enabled boolean NOT NULL DEFAULT true, revision integer NOT NULL DEFAULT 1,
    last_post_id bigint, last_read_at timestamptz, last_error text,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS job_sources_name ON job_sources(owner_id,kind,lower(name));
  ALTER TABLE job_postings ADD COLUMN IF NOT EXISTS programme text NOT NULL DEFAULT '';
  ALTER TABLE job_postings ADD COLUMN IF NOT EXISTS track text NOT NULL DEFAULT '';
  CREATE TABLE IF NOT EXISTS job_deleted_postings (
    owner_id text NOT NULL, url_key text NOT NULL, fingerprint text,
    deleted_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (owner_id,url_key)
  );
  CREATE INDEX IF NOT EXISTS job_deleted_postings_fingerprint ON job_deleted_postings(owner_id,fingerprint)
    WHERE fingerprint IS NOT NULL;
  ALTER TABLE job_postings ADD COLUMN IF NOT EXISTS closed_at timestamptz;
  UPDATE job_postings SET score=3.5 WHERE score_kind='short' AND excerpt='' AND score>3.5;
`;

export const postingActions = new Set([
  'list',
  'import',
  'posting_update',
  'sources',
  'source_update',
  'telegram',
]);

const importBytes = 8 * 1024 * 1024;
const historyDays = 30;
const shown = 50;
const firstReadDays = 14;
const mapDays = 30;
const mapOverlap = 2 * 86_400_000;
const mapTimeout = 120_000;
const morePages = 3;
const deletedTwinDays = 90;
const titleOnlyMost = 3.5;
const mostTexts = 60;
const textTimeout = 45_000;
const mostRefreshed = 200;
const refreshTimeout = 3 * 60_000;
const refreshAfter = 60_000;
const refreshEvery = 12 * 60 * 60_000;
const score = z.number().min(0).max(5);
const statusFilter = z.enum([...jobPostingStatuses, 'all']);
const appliedTime = z.iso.datetime({ offset: true }).refine(
  (value) => {
    const time = Date.parse(value);
    return time <= Date.now() + 5 * 60_000 && time >= Date.now() - 365 * 86_400_000;
  },
  { message: 'needs a time in the last year, not in the future' },
);

const candidate = z.object({
  url: z
    .string()
    .max(2048)
    .transform((value, context) => {
      const url = jobUrl(value);
      const key = jobUrlKey(value);
      if (url && key) return { url, key };
      context.addIssue({ code: 'custom', message: 'needs a public http or https link' });
      return z.NEVER;
    }),
  title: z
    .string()
    .transform((value) => clean(value, 200))
    .pipe(z.string().min(1, 'needs a title')),
  company: z
    .string()
    .nullish()
    .transform((value) => clean(value ?? '', 160)),
  location: z
    .string()
    .nullish()
    .transform((value) => clean(value ?? '', 160)),
  postedAt: z
    .string()
    .nullish()
    .transform((value) => isoDate(value)),
  excerpt: z
    .string()
    .nullish()
    .transform((value) => clean(value ?? '', 600)),
  detail: z
    .string()
    .nullish()
    .transform((value) => clean(value ?? '', 80)),
});

const webFile = z
  .array(
    z.object({
      url: z.string().max(2048),
      title: z.string().max(1000),
      company: z.string().max(1000).nullish(),
      location: z.string().max(1000).nullish(),
      postedAt: z.string().max(100).nullish(),
      summary: z.string().max(5000).nullish(),
    }),
  )
  .max(500);

const emailFile = z
  .array(
    z.object({
      id: z.string().max(500).nullish(),
      from: z.string().max(1000).nullish(),
      subject: z.string().max(2000).nullish(),
      date: z.string().max(200).nullish(),
      html: z.string().max(2_000_000).nullish(),
      text: z.string().max(1_000_000).nullish(),
    }),
  )
  .max(200);

const newCareersPage = z
  .object({
    url: z.string().trim().min(1).max(2048),
    company: z.string().max(1000).optional(),
  })
  .strict();

const toolInput = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('list'),
      status: statusFilter.optional(),
      minScore: score.optional(),
      scored: z.enum(['none', 'short', 'full']).optional(),
      source: z.enum(jobSourceKinds).optional(),
      sinceHours: z
        .int()
        .min(1)
        .max(24 * 60)
        .optional(),
      limit: z.int().min(1).max(200).optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('import'),
      workspaceFile: z.string().trim().min(1).max(4096).optional(),
      source: z.enum(['career-ops', 'map', 'email', 'web']),
      sweep: z.literal(true).optional(),
    })
    .strict()
    .refine((value) => !value.sweep || value.source === 'career-ops', {
      message: 'sweep goes only with source career-ops, for the weekly scan:full import.',
    })
    .refine(
      (value) =>
        value.source === 'email' ||
        (value.workspaceFile === undefined) === (value.source === 'map'),
      {
        message:
          'Source career-ops and web need workspaceFile, map takes none, and email works with or without one.',
      },
    ),
  z
    .object({
      action: z.literal('posting_update'),
      postings: z
        .array(
          z
            .object({
              id: z.uuid(),
              score: score.optional(),
              check: z.enum(['short', 'full']).optional(),
              summary: z.string().trim().max(1000).optional(),
              status: z.enum(jobPostingStatuses).optional(),
              programme: z.string().trim().max(160).optional(),
              track: z.string().trim().max(160).optional(),
              appliedAt: appliedTime.optional(),
              applicationRef: z
                .string()
                .max(1000)
                .transform((value) => clean(value, 200))
                .optional(),
            })
            .strict()
            .refine(
              (entry) =>
                entry.score !== undefined ||
                entry.summary !== undefined ||
                entry.status !== undefined ||
                entry.programme !== undefined ||
                entry.track !== undefined,
              {
                message:
                  'Each change needs score, summary, status, programme, track or more than one of them.',
              },
            )
            .refine(
              (entry) =>
                entry.status === 'applied' ||
                (entry.appliedAt === undefined && entry.applicationRef === undefined),
              { message: "appliedAt and applicationRef go only with status 'applied'." },
            ),
        )
        .min(1)
        .max(100),
    })
    .strict(),
  z.object({ action: z.literal('sources') }).strict(),
  z
    .object({
      action: z.literal('source_update'),
      telegram: z
        .object({
          add: z.array(telegramChannel).max(30).optional(),
          remove: z.array(telegramChannel).max(30).optional(),
        })
        .strict()
        .optional(),
      pages: z
        .object({
          add: z.array(newCareersPage).max(30).optional(),
          remove: z.array(z.string().trim().min(1).max(2048)).max(30).optional(),
        })
        .strict()
        .optional(),
      switches: z
        .object(
          Object.fromEntries(jobSwitches.map((key) => [key, z.boolean().optional()])) as Record<
            JobSwitch,
            z.ZodOptional<z.ZodBoolean>
          >,
        )
        .strict()
        .optional(),
    })
    .strict()
    .refine(
      (value) =>
        value.telegram !== undefined || value.pages !== undefined || value.switches !== undefined,
      { message: 'source_update needs telegram, pages, switches or more than one of them.' },
    ),
  z.object({ action: z.literal('telegram'), channel: telegramChannel.optional() }).strict(),
]);

type PostingFilter = {
  id?: string;
  minScore?: number;
  scored?: 'none' | 'short' | 'full';
  source?: JobSourceKind;
  sinceHours?: number;
  companyId?: string;
  search?: string;
};
type PostingRow = {
  id: string;
  url: string;
  title: string;
  company: string;
  company_id: string | null;
  company_name: string | null;
  linkedin_slug: string | null;
  location: string;
  posted_at: Date | null;
  excerpt: string;
  score: number | null;
  score_kind: 'short' | 'full' | null;
  summary: string;
  status: JobPosting['status'];
  closed_at: Date | null;
  programme: string;
  track: string;
  applied_at: Date | null;
  application_ref: string;
  tailored_cv_artifact_id: string | null;
  tailored_cv_name: string | null;
  apply_session_id: string | null;
  revision: number;
  first_seen_at: Date;
  last_seen_at: Date;
  sources: JobPosting['sources'];
};
type SourceRow = {
  kind: 'telegram' | 'switch';
  name: string;
  enabled: boolean;
  revision: number;
  last_post_id: string | null;
  last_read_at: Date | null;
  last_error: string | null;
};
type Created = {
  id: string;
  source: JobSourceKind;
  detail: string;
  company: string;
  title: string;
  location: string;
  url: string;
  postedAt: string | null;
  excerpt: string;
};

const shownUrl = (url: string) => (jobUrl(url) ? url : '');

function view(row: PostingRow): JobPosting {
  return {
    id: row.id,
    title: row.title,
    company: row.company,
    companyId: row.company_id,
    peopleLink: row.company_name ? peopleLink(row.linkedin_slug, row.company_name) : null,
    location: row.location,
    url: shownUrl(row.url),
    sources: row.sources.map((source) => ({ ...source, url: shownUrl(source.url) })),
    postedAt: row.posted_at?.toISOString() ?? null,
    score: row.score,
    scoreKind: row.score_kind,
    summary: row.summary,
    excerpt: row.excerpt,
    status: row.status,
    closed: row.closed_at !== null,
    programme: row.programme,
    track: row.track,
    appliedAt: row.status === 'applied' ? (row.applied_at?.toISOString() ?? null) : null,
    applicationRef: row.application_ref,
    tailoredCv:
      row.tailored_cv_artifact_id && row.tailored_cv_name
        ? {
            id: row.tailored_cv_artifact_id,
            name: row.tailored_cv_name,
            url: `/api/artifacts/${row.tailored_cv_artifact_id}`,
          }
        : null,
    applyChatId: row.apply_session_id,
    revision: row.revision,
    firstSeenAt: row.first_seen_at.toISOString(),
    lastSeenAt: row.last_seen_at.toISOString(),
  };
}

function channelView(row: SourceRow): JobChannel {
  return {
    name: row.name,
    enabled: row.enabled,
    revision: row.revision,
    lastPostId: row.last_post_id === null ? null : Number(row.last_post_id),
    lastReadAt: row.last_read_at?.toISOString() ?? null,
    lastError: row.last_error,
  };
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function createJobPostings(options: {
  pool: Pool;
  ownerId: string;
  read?: (threadId: string, path: string, maxBytes: number) => Promise<Uint8Array>;
  telegram?: TelegramChannels;
  map?: JobMap;
  mapFilters: (
    client: Query,
  ) => Promise<{ titles: string[]; unwanted: string[]; countries: string[] }>;
  texts?: JobTexts;
  alerts: JobAlerts;
  pages: CareersPages;
  scanSummary: (
    client: Query,
  ) => Promise<Pick<JobSourcesView, 'boards' | 'companies' | 'hasRoles'>>;
  turnWrite: <T>(
    turn: TurnRef,
    operation: (client: PoolClient) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
  owned: <T>(operation: (client: PoolClient) => Promise<T>) => Promise<T>;
  changed: () => void;
}) {
  const { pool, ownerId } = options;

  async function writer(client: Query, turn: TurnRef, what: string) {
    const lineage = await rootedIn(client, ownerId, turn);
    if (lineage === 'other')
      throw failure(`Only work started by an owner message, or a schedule, can ${what}.`, 403);
    return lineage;
  }

  const matching = `p.owner_id=$1 AND ($2::uuid IS NULL OR p.id=$2) AND ($3::real IS NULL OR p.score>=$3)
    AND ($4::text IS NULL OR ($4='none' AND p.score IS NULL) OR p.score_kind=$4)
    AND ($5::text IS NULL OR EXISTS (SELECT 1 FROM job_posting_links s WHERE s.owner_id=p.owner_id AND s.posting_id=p.id AND s.source=$5))
    AND ($6::int IS NULL OR p.first_seen_at>now()-make_interval(hours=>$6))
    AND ($7::uuid IS NULL OR p.company_id=$7)
    AND ($8::text[] IS NULL OR NOT EXISTS (SELECT 1 FROM unnest($8::text[]) word
      WHERE strpos(lower(concat_ws(' ',p.title,p.company,p.location)),word)=0))`;
  const matched = (filter: PostingFilter) => [
    ownerId,
    filter.id ?? null,
    filter.minScore ?? null,
    filter.scored ?? null,
    filter.source ?? null,
    filter.sinceHours ?? null,
    filter.companyId ?? null,
    filter.search?.toLowerCase().split(/\s+/).filter(Boolean) ?? null,
  ];

  async function counted(client: Query, filter: PostingFilter) {
    const counts = Object.fromEntries(jobPostingStatuses.map((status) => [status, 0])) as Record<
      JobPosting['status'],
      number
    >;
    const { rows } = await client.query<{ status: JobPosting['status']; count: number }>(
      `SELECT p.status,count(*)::int AS count FROM job_postings p WHERE ${matching} GROUP BY p.status`,
      matched(filter),
    );
    for (const row of rows) if (row.status in counts) counts[row.status] = row.count;
    return counts;
  }

  async function postings(
    client: Query,
    filter: PostingFilter & { status?: z.infer<typeof statusFilter>; limit?: number } = {},
  ) {
    const { rows } = await client.query<PostingRow>(
      `SELECT p.*,a.name AS tailored_cv_name,c.name AS company_name,c.linkedin_slug,COALESCE((SELECT json_agg(json_build_object('kind',l.source,'detail',l.source_detail,'url',l.url)
           ORDER BY l.first_seen_at,l.url_key) FROM job_posting_links l WHERE l.owner_id=p.owner_id AND l.posting_id=p.id),'[]') AS sources
       FROM job_postings p
       LEFT JOIN artifacts a ON a.id=p.tailored_cv_artifact_id AND a.owner_id=p.owner_id AND a.deleting_at IS NULL
       LEFT JOIN job_companies c ON c.id=p.company_id AND c.owner_id=p.owner_id
       WHERE ${matching} AND ($9::text IS NULL OR $9='all' OR p.status=$9)
       ORDER BY p.closed_at IS NOT NULL,p.score DESC NULLS LAST,p.first_seen_at DESC,p.id LIMIT $10`,
      [...matched(filter), filter.status ?? null, filter.limit ?? 50],
    );
    return rows.map(view);
  }

  async function onePosting(client: Query, id: string) {
    const found = (await postings(client, { id: parse(z.uuid(), id, 'The posting id') }))[0];
    if (!found) throw failure('Posting not found.', 404);
    return found;
  }

  async function described(rows: JobCandidate[], signal?: AbortSignal) {
    const reader = options.texts;
    const keyed = rows.flatMap((row) => {
      const key = !row.excerpt && reader?.reads(row.url) ? jobUrlKey(row.url) : null;
      return key ? [{ url: row.url, key }] : [];
    });
    if (!reader || !keyed.length) return rows;
    const done = new Set(
      (
        await pool.query<{ url_key: string }>(
          `SELECT l.url_key FROM job_posting_links l
             JOIN job_postings p ON p.owner_id=l.owner_id AND p.id=l.posting_id
             WHERE l.owner_id=$1 AND l.url_key=ANY($2::text[])
               AND (p.excerpt<>'' OR p.score_kind='full' OR p.status NOT IN ('new','shortlisted'))
           UNION SELECT url_key FROM job_deleted_postings WHERE owner_id=$1 AND url_key=ANY($2::text[])`,
          [ownerId, keyed.map((row) => row.key)],
        )
      ).rows.map((row) => row.url_key),
    );
    const urls = keyed.filter((row) => !done.has(row.key)).map((row) => row.url);
    if (!urls.length) return rows;
    const { texts, problems } = await reader.read(
      urls.slice(0, mostTexts),
      AbortSignal.any([AbortSignal.timeout(textTimeout), ...(signal ? [signal] : [])]),
    );
    signal?.throwIfAborted();
    if (problems[0]) logFailure('job_text_failed', new Error(problems[0]));
    return rows.map((row) => {
      const text = texts.get(row.url);
      return text ? { ...row, excerpt: askedFor(text) } : row;
    });
  }

  async function learned(client: Query, id: string, excerpt: string) {
    const { rows } = await client.query<{ again: boolean }>(
      `UPDATE job_postings SET excerpt=$3,summary='',revision=revision+1,
         score=CASE WHEN status='new' THEN NULL ELSE score END,
         score_kind=CASE WHEN status='new' THEN NULL ELSE score_kind END
       WHERE owner_id=$1 AND id=$2 AND excerpt='' AND status IN ('new','shortlisted')
         AND score_kind IS DISTINCT FROM 'full' RETURNING status='new' AS again`,
      [ownerId, id, excerpt],
    );
    return rows[0]?.again ?? false;
  }

  async function refresh(signal?: AbortSignal) {
    const reader = options.texts;
    if (!reader) return;
    const { rows } = await pool.query<{ id: string; urls: string[]; closed: boolean }>(
      `SELECT p.id,p.closed_at IS NOT NULL AS closed,ARRAY(SELECT l.url FROM job_posting_links l
           WHERE l.owner_id=p.owner_id AND l.posting_id=p.id ORDER BY l.first_seen_at,l.url_key) AS urls
       FROM job_postings p WHERE p.owner_id=$1 AND p.status IN ('new','shortlisted')
       ORDER BY p.status='shortlisted' DESC,p.score DESC NULLS LAST,p.first_seen_at DESC,p.id`,
      [ownerId],
    );
    const open = rows
      .flatMap(({ id, urls, closed }) => {
        const url = urls.find((entry) => reader.reads(entry));
        return url ? [{ id, url, closed }] : [];
      })
      .slice(0, mostRefreshed);
    if (!open.length) return;
    const { texts, gone, problems } = await reader.read(
      open.map((row) => row.url),
      AbortSignal.any([AbortSignal.timeout(refreshTimeout), ...(signal ? [signal] : [])]),
    );
    if (signal?.aborted) return;
    if (problems[0]) logFailure('job_text_failed', new Error(problems[0]));
    await options.owned(async (client) => {
      for (const { id, url, closed } of open) {
        const text = texts.get(url);
        if (gone.has(url) !== closed && (text || gone.has(url)))
          await client.query(
            `UPDATE job_postings SET closed_at=CASE WHEN $3 THEN now() END,revision=revision+1
             WHERE owner_id=$1 AND id=$2 AND status IN ('new','shortlisted')`,
            [ownerId, id, gone.has(url)],
          );
        if (text) await learned(client, id, askedFor(text));
      }
    });
    options.changed();
  }

  function watch(signal?: AbortSignal) {
    if (!options.texts || signal?.aborted) return;
    const run = () =>
      void refresh(signal).catch((error) => logFailure('job_refresh_failed', error));
    const timers = [setTimeout(run, refreshAfter), setInterval(run, refreshEvery)];
    for (const timer of timers) timer.unref?.();
    signal?.addEventListener('abort', () => timers.forEach((timer) => clearTimeout(timer)), {
      once: true,
    });
  }

  async function importRows(client: Query, kind: JobSourceKind, rows: JobCandidate[]) {
    const counts = { read: rows.length, new: 0, known: 0, merged: 0, skipped: 0 };
    let again = 0;
    const problems: string[] = [];
    const created: Created[] = [];
    let deleted = 0;
    const seen = new Set<string>();
    for (const [index, raw] of rows.entries()) {
      const parsed = candidate.safeParse(raw);
      if (!parsed.success) {
        counts.skipped++;
        const issue = parsed.error.issues[0]!;
        if (problems.length < 5)
          problems.push(`row ${index + 1} (${issue.path.join('.') || 'row'}): ${issue.message}`);
        continue;
      }
      const row = parsed.data;
      if (seen.has(row.url.key)) {
        counts.known++;
        continue;
      }
      seen.add(row.url.key);
      const known = await client.query<{ posting_id: string }>(
        `UPDATE job_posting_links SET last_seen_at=now() WHERE owner_id=$1 AND url_key=$2 RETURNING posting_id`,
        [ownerId, row.url.key],
      );
      if (known.rowCount) {
        const posting = [ownerId, known.rows[0]!.posting_id];
        await client.query(
          'UPDATE job_postings SET last_seen_at=now() WHERE owner_id=$1 AND id=$2',
          posting,
        );
        if (row.excerpt && (await learned(client, known.rows[0]!.posting_id, row.excerpt))) again++;
        counts.known++;
        continue;
      }
      const fingerprint = jobFingerprint(row.company, row.title, row.location);
      if (await wasDeleted(client, row.url.key, fingerprint)) {
        counts.known++;
        deleted++;
        continue;
      }
      const twin =
        fingerprint &&
        (
          await client.query<{ id: string }>(
            `SELECT p.id FROM job_postings p WHERE p.owner_id=$1 AND p.fingerprint=$2
               AND ((p.status='applied' AND p.applied_at>now()-make_interval(days=>${deletedTwinDays}))
                 OR NOT EXISTS (SELECT 1 FROM job_posting_links l WHERE l.owner_id=$1 AND l.posting_id=p.id
                   AND l.source=$3 AND l.source_detail=$4))
             ORDER BY p.status='applied' DESC,p.first_seen_at,p.id LIMIT 1`,
            [ownerId, fingerprint, kind, row.detail],
          )
        ).rows[0];
      const id = twin ? twin.id : randomUUID();
      if (twin) {
        await client.query(
          `UPDATE job_postings SET last_seen_at=now(),posted_at=COALESCE(posted_at,$3),
             excerpt=CASE WHEN excerpt='' THEN $4 ELSE excerpt END WHERE owner_id=$1 AND id=$2`,
          [ownerId, id, row.postedAt, row.excerpt],
        );
        counts.merged++;
      } else {
        await client.query(
          `INSERT INTO job_postings(id,owner_id,url_key,url,fingerprint,title,company,location,posted_at,excerpt,company_id)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
          [
            id,
            ownerId,
            row.url.key,
            row.url.url,
            fingerprint,
            row.title,
            row.company,
            row.location,
            row.postedAt,
            row.excerpt,
            await ensureCompany(client, ownerId, row.company),
          ],
        );
        counts.new++;
        created.push({
          id,
          source: kind,
          detail: row.detail,
          company: row.company,
          title: row.title,
          location: row.location,
          url: row.url.url,
          postedAt: row.postedAt,
          excerpt: row.excerpt,
        });
      }
      await client.query(
        `INSERT INTO job_posting_links(owner_id,url_key,posting_id,source,source_detail,url) VALUES($1,$2,$3,$4,$5,$6)`,
        [ownerId, row.url.key, id, kind, row.detail, row.url.url],
      );
    }
    return { counts, problems, created, deleted, again };
  }

  async function wasDeleted(client: Query, key: string, fingerprint: string | null) {
    const { rowCount } = await client.query(
      `SELECT 1 FROM job_deleted_postings WHERE owner_id=$1 AND (url_key=$2 OR (fingerprint=$3
         AND deleted_at>now()-make_interval(days=>${deletedTwinDays})
         AND NOT EXISTS (SELECT 1 FROM job_postings p WHERE p.owner_id=$1 AND p.fingerprint=$3))) LIMIT 1`,
      [ownerId, key, fingerprint],
    );
    return Boolean(rowCount);
  }

  async function removePosting(client: Query, id: string) {
    const row = (
      await client.query<{ busy: boolean }>(
        `SELECT ${applyOpen} OR EXISTS (SELECT 1 FROM tasks t WHERE t.owner_id=p.owner_id
           AND t.id=p.apply_session_id AND t.state='open') AS busy
         FROM job_postings p LEFT JOIN job_companies c ON c.owner_id=p.owner_id AND c.id=p.company_id
         WHERE p.owner_id=$1 AND p.id=$2 FOR UPDATE OF p`,
        [ownerId, parse(z.uuid(), id, 'The posting id')],
      )
    ).rows[0];
    if (!row) throw failure('Posting not found.', 404);
    if (row.busy)
      throw failure(
        'The apply task for this company is still open. Stop that task, then delete the posting.',
        409,
      );
    await removePostings(client, [id]);
  }

  async function removePostings(client: Query, ids: string[]) {
    await client.query(
      `INSERT INTO job_deleted_postings(owner_id,url_key,fingerprint)
       SELECT p.owner_id,k.url_key,p.fingerprint FROM job_postings p
       CROSS JOIN LATERAL (SELECT p.url_key UNION SELECT l.url_key FROM job_posting_links l
         WHERE l.owner_id=p.owner_id AND l.posting_id=p.id) k
       WHERE p.owner_id=$1 AND p.id=ANY($2::uuid[]) ON CONFLICT DO NOTHING`,
      [ownerId, ids],
    );
    await client.query(
      `UPDATE job_events SET posting_id=NULL WHERE owner_id=$1 AND posting_id=ANY($2::uuid[])`,
      [ownerId, ids],
    );
    const { rows } = await client.query<{ file: string | null }>(
      `DELETE FROM job_postings WHERE owner_id=$1 AND id=ANY($2::uuid[]) RETURNING tailored_cv_artifact_id AS file`,
      [ownerId, ids],
    );
    await client.query(
      `UPDATE artifacts a SET expires_at=clock_timestamp() WHERE a.owner_id=$1 AND a.id=ANY($2::uuid[]) AND a.deleting_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM job_cvs c WHERE c.owner_id=$1 AND (c.artifact_id=a.id OR c.pdf_artifact_id=a.id))
         AND NOT EXISTS (SELECT 1 FROM job_postings p WHERE p.owner_id=$1 AND p.tailored_cv_artifact_id=a.id)`,
      [ownerId, rows.flatMap((row) => row.file ?? [])],
    );
    return rows.length;
  }

  function report(
    result: Awaited<ReturnType<typeof importRows>>,
    extra: Record<string, unknown> = {},
  ) {
    return {
      ...result.counts,
      ...(result.deleted ? { deletedByOwner: result.deleted } : {}),
      ...(result.again
        ? {
            checkAgain: `Nod can now read what ${result.again} earlier postings ask for, so they need a new short check: jobs list {scored:'none'}.`,
          }
        : {}),
      ...extra,
      ...(result.problems.length ? { problems: result.problems } : {}),
      postings: result.created.slice(0, shown),
      ...(result.created.length > shown
        ? {
            more: `${result.created.length - shown} more new postings; read them with jobs list {status:'new', scored:'none'}.`,
          }
        : {}),
    };
  }

  function json(text: string, what: string) {
    try {
      return JSON.parse(text) as unknown;
    } catch (error) {
      const position = /position (\d+)/.exec(message(error))?.[1];
      throw failure(`${what} isn't valid JSON${position ? ` (from character ${position})` : ''}.`);
    }
  }

  function candidates(source: 'career-ops' | 'email' | 'web', text: string) {
    if (source === 'career-ops') {
      if (/^\s*[[{]/.test(text))
        throw failure(
          "A career-ops import reads career-ops' data/scan-history.tsv, and this file is JSON.",
        );
      try {
        const { rows, old, other } = scanHistoryPostings(
          text,
          new Date(Date.now() - historyDays * 86_400_000),
        );
        return { rows, extra: { older: old, notAdded: other } };
      } catch (error) {
        throw failure(`The scan history can't be read: ${message(error)}.`);
      }
    }
    if (source === 'email') {
      const emails = parse(
        emailFile,
        json(text, 'The alert email file'),
        'The alert email file, a JSON array of {id, from, subject, date, html or text}',
      );
      return {
        rows: emails.flatMap((email) => alertPostings(email)),
        extra: { emails: emails.length },
      };
    }
    const rows = parse(
      webFile,
      json(text, 'The postings file'),
      'The postings file, a JSON array of {url, title, company, location, postedAt, summary}',
    );
    return {
      rows: rows.map((row): JobCandidate => ({
        url: row.url,
        title: row.title,
        company: row.company ?? '',
        location: row.location ?? '',
        postedAt: row.postedAt ?? null,
        excerpt: row.summary ?? '',
        detail: siteOf(row.url),
      })),
      extra: {},
    };
  }

  async function workspaceFile(
    turn: TurnRef,
    path: string,
    read: NonNullable<typeof options.read>,
  ) {
    const own = turnFile(turn, path);
    const common = turnFile({ threadId: turn.threadId }, path);
    if (!own) throw new Error('It is outside this workspace.');
    try {
      return await read(turn.threadId, own, importBytes);
    } catch (error) {
      if (!common?.startsWith('shared/') || common === own) throw error;
      return read(turn.threadId, common, importBytes);
    }
  }

  async function sourceRead(client: Query, key: JobSwitch, at = new Date()) {
    await client.query(
      `INSERT INTO job_sources(id,owner_id,kind,name,enabled,last_read_at) VALUES($1,$2,'switch',$3,$4,$5)
       ON CONFLICT (owner_id,kind,lower(name)) DO UPDATE SET last_read_at=$5`,
      [randomUUID(), ownerId, key, jobSwitchDefaults[key], at],
    );
  }

  async function importAlerts(turn: TurnRef, signal?: AbortSignal) {
    await writer(pool, turn, 'import job postings');
    const source = (await sources(pool)).switches.find((entry) => entry.key === 'email')!;
    if (!source.enabled)
      throw failure(
        "The owner turned job-alert emails off on the Sources tab, so Nod doesn't read them. Turn them on with source_update only when the owner asks for it.",
        403,
      );
    const found = await options.alerts.read(source.lastRunAt, signal);
    const read = await described(
      found.emails.flatMap((email) => email.rows),
      signal,
    );
    const texts = new Map(read.map((row) => [row.url, row.excerpt]));
    return options.turnWrite(
      turn,
      async (client) => {
        await writer(client, turn, 'import job postings');
        const emails = await options.alerts.claim(client, found.emails);
        const { counts, deleted } = await importRows(
          client,
          'email',
          emails.flatMap((email) =>
            email.rows.map((row) => ({ ...row, excerpt: row.excerpt || texts.get(row.url) })),
          ),
        );
        await sourceRead(client, 'email', found.readUpTo);
        const next = [
          ...(found.waiting ? ['More alerts are waiting: call this import again.'] : []),
          ...(counts.new ? ["Read the new postings with jobs list {scored:'none'}."] : []),
        ].join(' ');
        return {
          ...counts,
          ...(deleted ? { deletedByOwner: deleted } : {}),
          emails: emails.length,
          ...Object.fromEntries(
            alertStates.map((state) => [
              state,
              emails.filter((email) => email.state === state).length,
            ]),
          ),
          seenBefore: found.seenBefore,
          waiting: found.waiting,
          ...(next ? { next } : {}),
        };
      },
      signal,
    );
  }

  async function importMap(turn: TurnRef, signal?: AbortSignal) {
    if (!options.map) throw failure('Searching the career-ops Map is unavailable here.', 503);
    await writer(pool, turn, 'import job postings');
    const source = (await sources(pool)).switches.find((entry) => entry.key === 'map')!;
    if (!source.enabled)
      throw failure(
        "The career-ops Map is off on the Sources tab, so Nod doesn't send it anything. Turn it on with source_update only when the owner asks for it.",
        403,
      );
    const { titles, unwanted, countries } = await options.mapFilters(pool);
    const queries = mapSearches(titles);
    if (!queries.length || !countries.length)
      throw failure(
        `The career-ops Map needs ${queries.length ? 'a country in the profile, under its regions or location' : 'target roles in the profile'}.`,
      );
    const started = new Date();
    const earliest = started.getTime() - mapDays * 86_400_000;
    const last = source.lastRunAt ? Date.parse(source.lastRunAt) - mapOverlap : earliest;
    const found = await options.map.search({
      queries,
      countries,
      since: new Date(Math.max(earliest, last)),
      signal: AbortSignal.any([AbortSignal.timeout(mapTimeout), ...(signal ? [signal] : [])]),
    });
    if (found.problem && !found.jobs.length) throw failure(found.problem, 502);
    const fitting = found.jobs.filter((job) => titleFits(job.title, titles, unwanted));
    const read = await described(
      fitting.map((job) => ({ ...job, excerpt: '', detail: 'career-ops Map' })),
      signal,
    );
    return options.turnWrite(
      turn,
      async (client) => {
        await writer(client, turn, 'import job postings');
        if (!found.problem) await sourceRead(client, 'map', started);
        return report(await importRows(client, 'career-ops', read), {
          otherTitles: found.jobs.length - fitting.length,
          ...(found.problem ? { problem: `${found.problem} The next run reads the rest.` } : {}),
          ...(found.more && !found.problem
            ? { more: 'The Map holds more matches than one run reads.' }
            : {}),
        });
      },
      signal,
    );
  }

  async function importFile(
    turn: TurnRef,
    request: {
      workspaceFile: string;
      source: 'career-ops' | 'email' | 'web';
      sweep?: true | undefined;
    },
    signal?: AbortSignal,
  ) {
    if (!options.read) throw failure('The workspace is unavailable.', 503);
    const lineage = await writer(pool, turn, 'import job postings');
    if (lineage === 'schedule') {
      const on = new Map((await sources(pool)).switches.map((entry) => [entry.key, entry.enabled]));
      const off =
        request.source === 'email'
          ? !on.get('email')
          : request.source === 'career-ops' && !on.get('scan') && !on.get('scan:full');
      if (off)
        throw failure(
          `The owner turned ${request.source === 'email' ? 'job-alert emails' : 'the career-ops scanners'} off on the Sources tab, so scheduled work doesn't import from them.`,
          403,
        );
    }
    let bytes: Uint8Array;
    try {
      bytes = await workspaceFile(turn, request.workspaceFile, options.read);
    } catch (error) {
      throw failure(
        `Nod couldn't read ${request.workspaceFile}: ${message(error)} The file is missing, outside this workspace or larger than ${importBytes / 1024 / 1024} MB, the most one import reads.${request.source === 'career-ops' ? ' For career-ops, import data/scan-new.tsv, which career-ops scan writes with only the recent rows it added.' : ''}`,
      );
    }
    const { rows, extra } = candidates(request.source, Buffer.from(bytes).toString('utf8'));
    const read = await described(rows, signal);
    return options.turnWrite(
      turn,
      async (client) => {
        await writer(client, turn, 'import job postings');
        if (request.sweep) await sourceRead(client, 'scan:full');
        return report(await importRows(client, request.source, read), extra);
      },
      signal,
    );
  }

  async function updatePostings(
    turn: TurnRef,
    changes: Array<{
      id: string;
      score?: number;
      check?: 'short' | 'full';
      summary?: string;
      status?: JobPosting['status'];
      programme?: string;
      track?: string;
      appliedAt?: string;
      applicationRef?: string;
    }>,
    signal?: AbortSignal,
  ) {
    return options.turnWrite(
      turn,
      async (client) => {
        const lineage: Lineage = await rootedIn(client, ownerId, turn);
        const chat = lineage === 'owner' ? null : await applyChatOf(client, ownerId, turn);
        if (lineage === 'other' && !chat)
          throw failure(
            "Only work started by an owner message, a schedule, or a company's apply task can change job postings.",
            403,
          );
        const session = (
          await client.query<{ session_id: string }>(
            `SELECT u.session_id FROM turns u JOIN tasks t ON t.id=u.session_id AND t.owner_id=u.owner_id
             WHERE u.id=$1 AND u.owner_id=$2`,
            [turn.turnId, ownerId],
          )
        ).rows[0]?.session_id;
        const updated: Array<ReturnType<typeof toolPosting>> = [];
        const kept: Array<{ id: string; status: string; reason: string }> = [];
        const missing: string[] = [];
        for (const change of changes) {
          const current = (
            await client.query<{
              status: JobPosting['status'];
              company_id: string | null;
              excerpt: string;
            }>(
              'SELECT status,company_id,excerpt FROM job_postings WHERE owner_id=$1 AND id=$2 FOR UPDATE',
              [ownerId, change.id],
            )
          ).rows[0];
          if (!current) {
            missing.push(change.id);
            continue;
          }
          const ownChat = Boolean(chat && current.company_id === chat.companyId);
          if (lineage === 'other' && !ownChat)
            throw failure(
              `The posting ${change.id} belongs to another company. This apply task changes only its own company's postings.`,
              403,
            );
          if (change.status === 'applied' && lineage !== 'owner' && !ownChat)
            throw failure(
              "Only work started by an owner message, or the company's own apply task, can mark a posting applied.",
              403,
            );
          let status = change.status;
          const allowed =
            status === 'applied'
              ? current.status === 'new' || current.status === 'shortlisted'
              : current.status === 'new';
          if (status && status !== current.status && lineage !== 'owner' && !allowed) {
            kept.push({
              id: change.id,
              status: current.status,
              reason:
                status === 'applied'
                  ? 'The owner skipped this posting, so only the owner can mark it applied.'
                  : 'The owner already chose this status; work the owner didn’t start changes only new postings.',
            });
            status = undefined;
          }
          const applying = status === 'applied';
          const titleOnly = change.check !== 'full' && !current.excerpt;
          const score =
            change.score === undefined
              ? null
              : titleOnly
                ? Math.min(change.score, titleOnlyMost)
                : change.score;
          await client.query(
            `UPDATE job_postings SET score=COALESCE($3,score),score_kind=CASE WHEN $3::real IS NULL THEN score_kind ELSE $4 END,
               summary=COALESCE($5,summary),status=COALESCE($6,status),
               programme=COALESCE($7,programme),track=COALESCE($8,track),
               applied_at=CASE WHEN $9 THEN COALESCE($10::timestamptz,CASE WHEN status='applied' THEN applied_at END,now())
                 WHEN $6::text IS NOT NULL THEN NULL ELSE applied_at END,
               application_ref=CASE WHEN $9 THEN COALESCE($11,application_ref) ELSE application_ref END,
               apply_session_id=CASE WHEN $9 THEN COALESCE($12::uuid,apply_session_id) ELSE apply_session_id END,
               revision=revision+1,updated_at=now()
             WHERE owner_id=$1 AND id=$2 AND (
               ($3::real IS NOT NULL AND (score IS DISTINCT FROM $3::real OR score_kind IS DISTINCT FROM $4::text))
               OR ($5::text IS NOT NULL AND summary IS DISTINCT FROM $5::text)
               OR ($6::text IS NOT NULL AND status IS DISTINCT FROM $6::text)
               OR ($7::text IS NOT NULL AND programme IS DISTINCT FROM $7::text)
               OR ($8::text IS NOT NULL AND track IS DISTINCT FROM $8::text)
               OR ($9 AND $10::timestamptz IS NOT NULL AND applied_at IS DISTINCT FROM $10::timestamptz)
               OR ($9 AND $11::text IS NOT NULL AND application_ref IS DISTINCT FROM $11::text))`,
            [
              ownerId,
              change.id,
              score,
              change.check ?? 'short',
              change.summary ?? null,
              status ?? null,
              change.programme ?? null,
              change.track ?? null,
              applying,
              applying ? (change.appliedAt ?? null) : null,
              applying ? (change.applicationRef ?? null) : null,
              applying ? (ownChat ? chat!.sessionId : (session ?? null)) : null,
            ],
          );
          updated.push(toolPosting(await onePosting(client, change.id)));
        }
        return {
          updated,
          ...(kept.length ? { kept } : {}),
          ...(missing.length ? { missing } : {}),
        };
      },
      signal,
    );
  }

  async function sourceRows(client: Query) {
    return (
      await client.query<SourceRow>(
        `SELECT kind,name,enabled,revision,last_post_id,last_read_at,last_error FROM job_sources
         WHERE owner_id=$1 ORDER BY kind,lower(name)`,
        [ownerId],
      )
    ).rows;
  }

  async function sources(client: Query): Promise<JobSourcesView> {
    const rows = await sourceRows(client);
    const switches = jobSwitches.map((key) => {
      const row = rows.find((entry) => entry.kind === 'switch' && entry.name === key);
      return row
        ? {
            key,
            enabled: row.enabled,
            revision: row.revision,
            lastRunAt: row.last_read_at?.toISOString() ?? null,
          }
        : { key, enabled: jobSwitchDefaults[key], revision: 0, lastRunAt: null };
    });
    const sweep = switches.find((entry) => entry.key === 'scan:full');
    const summary = await options.scanSummary(client);
    return {
      channels: rows.filter((row) => row.kind === 'telegram').map(channelView),
      pages: await options.pages.list(client),
      switches,
      sweepDue: Boolean(
        sweep?.enabled &&
        summary.hasRoles &&
        (!sweep.lastRunAt || Date.parse(sweep.lastRunAt) <= Date.now() - 7 * 86_400_000),
      ),
      ...summary,
    };
  }

  async function addChannel(client: Query, name: string) {
    const { rowCount } = await client.query(
      `INSERT INTO job_sources(id,owner_id,kind,name) VALUES($1,$2,'telegram',$3) ON CONFLICT DO NOTHING`,
      [randomUUID(), ownerId, name],
    );
    return Boolean(rowCount);
  }

  async function removeChannel(client: Query, name: string) {
    const { rowCount } = await client.query(
      `DELETE FROM job_sources WHERE owner_id=$1 AND kind='telegram' AND lower(name)=lower($2)`,
      [ownerId, name],
    );
    return Boolean(rowCount);
  }

  async function setSource(
    client: Query,
    kind: 'telegram' | 'switch',
    name: string,
    enabled: boolean,
    expected?: number,
  ) {
    const row = (await sourceRows(client)).find(
      (entry) => entry.kind === kind && entry.name.toLowerCase() === name.toLowerCase(),
    );
    if (expected !== undefined && (row?.revision ?? 0) !== expected)
      throw failure(
        'This source changed since you opened the Sources tab. Reload it, then make your change again.',
        409,
      );
    if (!row) {
      if (kind === 'telegram') throw failure('That channel is not on your list.', 404);
      await client.query(
        `INSERT INTO job_sources(id,owner_id,kind,name,enabled) VALUES($1,$2,'switch',$3,$4)`,
        [randomUUID(), ownerId, name, enabled],
      );
      return;
    }
    if (row.enabled !== enabled)
      await client.query(
        `UPDATE job_sources SET enabled=$4,revision=revision+1,updated_at=now()
         WHERE owner_id=$1 AND kind=$2 AND lower(name)=lower($3)`,
        [ownerId, kind, name, enabled],
      );
  }

  async function updateSources(
    turn: TurnRef,
    request: {
      telegram?: { add?: string[]; remove?: string[] };
      pages?: { add?: NewCareersPage[]; remove?: string[] };
      switches?: Partial<Record<JobSwitch, boolean>>;
    },
    signal?: AbortSignal,
  ) {
    return options.turnWrite(
      turn,
      async (client) => {
        if ((await rootedIn(client, ownerId, turn)) !== 'owner')
          throw failure('Only work started by an owner message can change job sources.', 403);
        const added: string[] = [];
        for (const name of request.telegram?.add ?? []) {
          if (await addChannel(client, name)) added.push(name);
          else await setSource(client, 'telegram', name, true);
        }
        const removed: string[] = [];
        for (const name of request.telegram?.remove ?? [])
          if (await removeChannel(client, name)) removed.push(name);
        for (const page of request.pages?.add ?? [])
          if (await options.pages.add(client, page)) added.push(page.url);
        for (const address of request.pages?.remove ?? [])
          if (await options.pages.removeAddress(client, address)) removed.push(address);
        for (const key of jobSwitches) {
          const enabled = request.switches?.[key];
          if (enabled !== undefined) await setSource(client, 'switch', key, enabled);
        }
        return { added, removed, ...(await sources(client)) };
      },
      signal,
    );
  }

  async function channelPosts(channel: JobChannel, signal: AbortSignal) {
    const reader = options.telegram!;
    const last = channel.lastPostId;
    let page = await reader.read(channel.name, { signal });
    const posts = new Map<number, TelegramPost>(page.map((post) => [post.id, post]));
    for (let more = 0; last !== null && more < morePages && page.length; more++) {
      const oldest = Math.min(...page.map((post) => post.id));
      if (oldest <= last + 1) break;
      page = await reader.read(channel.name, { before: oldest, signal });
      for (const post of page) posts.set(post.id, post);
    }
    const cutoff = Date.now() - firstReadDays * 86_400_000;
    const ids = [...posts.keys()];
    return {
      top: ids.length ? Math.max(...ids) : null,
      posts: [...posts.values()]
        .filter((post) =>
          last !== null ? post.id > last : !post.date || Date.parse(post.date) >= cutoff,
        )
        .sort((a, b) => a.id - b.id),
    };
  }

  async function readTelegram(turn: TurnRef, name: string | undefined, signal?: AbortSignal) {
    if (!options.telegram) throw failure('Reading Telegram channels is unavailable here.', 503);
    await writer(pool, turn, 'read job channels');
    const channels = (await sources(pool)).channels.filter(
      (channel) => channel.enabled && (!name || channel.name.toLowerCase() === name.toLowerCase()),
    );
    if (name && !channels.length)
      throw failure(
        `${name} isn't an enabled channel on the Sources tab. Add a channel only when the owner accepts it.`,
        404,
      );
    const operation = signal ?? new AbortController().signal;
    const reads: Array<{
      channel: JobChannel;
      read?: { posts: TelegramPost[]; top: number | null };
      error?: string;
    }> = [];
    for (const channel of channels) {
      try {
        reads.push({
          channel,
          read: await channelPosts(
            channel,
            AbortSignal.any([operation, AbortSignal.timeout(30_000)]),
          ),
        });
      } catch (error) {
        operation.throwIfAborted();
        reads.push({ channel, error: message(error) });
      }
    }
    return options.turnWrite(
      turn,
      async (client) => {
        await writer(client, turn, 'read job channels');
        const summary: Array<Record<string, unknown>> = [];
        const created: Created[] = [];
        for (const { channel, read, error } of reads) {
          if (!read) {
            await client.query(
              `UPDATE job_sources SET last_error=$3,last_read_at=now()
               WHERE owner_id=$1 AND kind='telegram' AND lower(name)=lower($2)`,
              [ownerId, channel.name, error],
            );
            summary.push({ channel: channel.name, error });
            continue;
          }
          const { posts, top } = read;
          const rows = posts.flatMap((post) => telegramPostings(channel.name, post));
          const result = await importRows(client, 'telegram', rows);
          await client.query(
            `UPDATE job_sources SET last_post_id=CASE WHEN $3::bigint IS NULL THEN last_post_id
                 ELSE GREATEST(COALESCE(last_post_id,0),$3::bigint) END,
               last_read_at=now(),last_error=NULL WHERE owner_id=$1 AND kind='telegram' AND lower(name)=lower($2)`,
            [ownerId, channel.name, top],
          );
          summary.push({
            channel: channel.name,
            posts: posts.length,
            ...result.counts,
            ...(result.problems.length ? { problems: result.problems } : {}),
          });
          created.push(...result.created);
        }
        return {
          channels: summary,
          postings: created.slice(0, shown),
          ...(created.length > shown
            ? { more: `${created.length - shown} more new postings; read them with jobs list.` }
            : {}),
        };
      },
      signal,
    );
  }

  function handles(raw: unknown) {
    const action =
      raw && typeof raw === 'object' ? (raw as { action?: unknown }).action : undefined;
    return typeof action === 'string' && postingActions.has(action);
  }

  async function execute(turn: TurnRef, raw: unknown, signal?: AbortSignal) {
    const request = parse(toolInput, raw, 'The jobs request');
    const value = await (async (): Promise<unknown> => {
      switch (request.action) {
        case 'list': {
          const { action: _action, ...filter } = request;
          return {
            postings: (await postings(pool, { status: 'new', ...filter }))
              .filter((posting) => !posting.closed || posting.status === 'applied')
              .map(toolPosting),
          };
        }
        case 'import': {
          const { workspaceFile, source, sweep } = request;
          if (source === 'map') return importMap(turn, signal);
          return workspaceFile === undefined
            ? importAlerts(turn, signal)
            : importFile(turn, { workspaceFile, source, sweep }, signal);
        }
        case 'posting_update':
          return updatePostings(turn, request.postings, signal);
        case 'sources':
          return sources(pool);
        case 'source_update':
          return updateSources(turn, request, signal);
        case 'telegram':
          return readTelegram(turn, request.channel, signal);
      }
    })();
    if (request.action !== 'list' && request.action !== 'sources') options.changed();
    return untrustedBlock('job search records', JSON.stringify(value));
  }

  function registerRoutes(app: FastifyInstance) {
    app.get<{ Querystring: Record<string, string | undefined> }>(
      '/api/jobs/postings',
      async (request): Promise<JobPostingsView> => {
        const query = parse(
          z
            .object({
              status: statusFilter.optional(),
              minScore: z.coerce.number().min(0).max(5).optional(),
              source: z.enum(jobSourceKinds).optional(),
              search: z.string().trim().min(1).max(80).optional(),
              limit: z.coerce.number().int().min(1).max(mostListed).optional(),
            })
            .strict(),
          request.query,
          'The postings filter',
        );
        const { status = 'new', limit = 100, ...filter } = query;
        const counts = await counted(pool, filter);
        const total =
          status === 'all'
            ? Object.values(counts).reduce((sum, count) => sum + count, 0)
            : counts[status];
        return { postings: await postings(pool, { ...filter, status, limit }), total, counts };
      },
    );
    app.patch<{ Params: { id: string } }>('/api/jobs/postings/:id', async (request) => {
      const change = parse(
        z.object({ status: z.enum(jobPostingStatuses), revision: z.int().min(0) }).strict(),
        request.body,
        'The posting change',
      );
      return options.owned(async (client) => {
        const current = await onePosting(client, request.params.id);
        if (current.revision !== change.revision)
          throw failure(
            'This posting changed since you loaded it. Reload the list, then make your change again.',
            409,
          );
        if (current.status !== change.status)
          await client.query(
            `UPDATE job_postings SET status=$3,applied_at=CASE WHEN $3='applied' THEN now() END,
               revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2`,
            [ownerId, current.id, change.status],
          );
        return onePosting(client, current.id);
      });
    });
    app.delete<{ Params: { id: string } }>('/api/jobs/postings/:id', async (request) => {
      await options.owned((client) => removePosting(client, request.params.id));
      return { ok: true };
    });
    app.get('/api/jobs/sources', () => sources(pool));
    app.post('/api/jobs/sources/telegram', async (request) => {
      const { name } = parse(
        z.object({ name: telegramChannel }).strict(),
        request.body,
        'The channel',
      );
      return options.owned(async (client) => {
        if (!(await addChannel(client, name)))
          throw failure(`${name} is already on your list.`, 409);
        return sources(client);
      });
    });
    app.patch<{ Params: { name: string } }>('/api/jobs/sources/telegram/:name', async (request) => {
      const change = parse(
        z.object({ enabled: z.boolean(), revision: z.int().min(0) }).strict(),
        request.body,
        'The channel change',
      );
      const name = parse(telegramChannel, request.params.name, 'The channel');
      return options.owned(async (client) => {
        await setSource(client, 'telegram', name, change.enabled, change.revision);
        return sources(client);
      });
    });
    app.delete<{ Params: { name: string } }>(
      '/api/jobs/sources/telegram/:name',
      async (request) => {
        const name = parse(telegramChannel, request.params.name, 'The channel');
        return options.owned(async (client) => {
          if (!(await removeChannel(client, name)))
            throw failure('That channel is not on your list.', 404);
          return sources(client);
        });
      },
    );
    app.post('/api/jobs/sources/pages', async (request) => {
      const page = parse(newCareersPage, request.body, 'The careers page', (issue) =>
        issue.path[0] === 'url' ? 'Enter the link to a careers page.' : undefined,
      );
      return options.owned(async (client) => {
        if (!(await options.pages.add(client, page)))
          throw failure('That page is already on your list.', 409);
        return sources(client);
      });
    });
    app.patch<{ Params: { id: string } }>('/api/jobs/sources/pages/:id', async (request) => {
      const change = parse(
        z.object({ enabled: z.boolean(), revision: z.int().min(0) }).strict(),
        request.body,
        'The page change',
      );
      return options.owned(async (client) => {
        await options.pages.change(client, request.params.id, change.enabled, change.revision);
        return sources(client);
      });
    });
    app.delete<{ Params: { id: string } }>('/api/jobs/sources/pages/:id', async (request) =>
      options.owned(async (client) => {
        await options.pages.remove(client, request.params.id);
        return sources(client);
      }),
    );
    app.put<{ Params: { key: string } }>('/api/jobs/sources/switches/:key', async (request) => {
      const key = parse(z.enum(jobSwitches), request.params.key, 'The source');
      const change = parse(
        z.object({ enabled: z.boolean(), revision: z.int().min(0) }).strict(),
        request.body,
        'The source change',
      );
      return options.owned(async (client) => {
        await setSource(client, 'switch', key, change.enabled, change.revision);
        return sources(client);
      });
    });
  }

  return {
    handles,
    execute,
    registerRoutes,
    one: onePosting,
    refresh,
    watch,
    remove: removePostings,
    ofCompany: (client: Query, companyId: string) =>
      postings(client, { companyId, status: 'all', limit: 100 }),
  };
}
