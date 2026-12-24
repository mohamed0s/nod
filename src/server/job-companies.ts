import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  jobCompanyFilters,
  jobPersonStatuses,
  jobStatusOrder,
  laterStatuses,
  type JobCompaniesView,
  type JobCompany,
  type JobCompanyFilter,
  type JobCompanyName,
  type JobCompanyView,
  type JobNoLuck,
  type JobNoLuckChoice,
  type JobNoLuckResult,
  type JobOpeningChoice,
  type JobPerson,
  type JobPersonStatus,
  type JobWaves,
} from '../shared/job-companies.ts';
import type { JobPeopleLink, JobPosting } from '../shared/job-postings.ts';
import { languageTag, type JobProfile } from '../shared/jobs.ts';
import { untrustedBlock } from '../shared/untrusted.ts';
import { tailoringRules, type JobDrafts } from './job-drafts.ts';
import { forgetAccept, takeAccept } from './job-accepts.ts';
import { companyReplies, followUpOf } from './job-mail.ts';
import {
  openingChoice,
  openingName,
  savedOpening,
  type JobOpenings,
  type StoredOpening,
} from './job-openings.ts';
import { companyKey, linkedInMessageUrl, linkedInProfileUrl } from './job-urls.ts';
import { clean } from './jobs-parsers.ts';
import {
  careersUrl,
  chatWaiting,
  companyLabel,
  failure,
  mostListed,
  namedAlias,
  parse,
  rootedIn,
  toolPosting,
  type Query,
  type TurnRef,
} from './jobs-shared.ts';

export const jobCompanyTables = `
  CREATE TABLE IF NOT EXISTS job_companies (
    id uuid PRIMARY KEY, owner_id text NOT NULL, name text NOT NULL, key text NOT NULL,
    linkedin_slug text, careers_url text,
    status text NOT NULL DEFAULT 'auto' CHECK (status IN ('auto','no_luck','keep_trying')),
    no_luck_at timestamptz, no_luck_by text CHECK (no_luck_by IN ('owner','rule')),
    apply_session_id uuid, apply_started_at timestamptz,
    revision integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS job_companies_key ON job_companies(owner_id,key);
  CREATE UNIQUE INDEX IF NOT EXISTS job_companies_slug ON job_companies(owner_id,linkedin_slug) WHERE linkedin_slug IS NOT NULL;
  CREATE TABLE IF NOT EXISTS job_people (
    id uuid PRIMARY KEY, owner_id text NOT NULL, company_id uuid NOT NULL REFERENCES job_companies(id),
    profile_key text NOT NULL, member_urn text,
    name text NOT NULL DEFAULT '', headline text NOT NULL DEFAULT '', language text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'invited'
      CHECK (status IN ('invited','accepted','asked','replied','referred','declined')),
    invited_at timestamptz, accepted_at timestamptz, asked_at timestamptz, replied_at timestamptz,
    referred_at timestamptz, declined_at timestamptz,
    draft text NOT NULL DEFAULT '', draft_revision integer NOT NULL DEFAULT 0,
    revision integer NOT NULL DEFAULT 0,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS job_people_profile ON job_people(owner_id,profile_key);
  CREATE UNIQUE INDEX IF NOT EXISTS job_people_member ON job_people(owner_id,member_urn) WHERE member_urn IS NOT NULL;
  CREATE INDEX IF NOT EXISTS job_people_company ON job_people(owner_id,company_id);
  CREATE TABLE IF NOT EXISTS job_company_aliases (
    owner_id text NOT NULL, key text NOT NULL, name text NOT NULL,
    company_id uuid NOT NULL REFERENCES job_companies(id) ON DELETE CASCADE, PRIMARY KEY (owner_id,key)
  );
  CREATE INDEX IF NOT EXISTS job_company_aliases_company ON job_company_aliases(company_id);
  CREATE TABLE IF NOT EXISTS job_company_apart (
    owner_id text NOT NULL, key text NOT NULL,
    company_id uuid NOT NULL REFERENCES job_companies(id) ON DELETE CASCADE, PRIMARY KEY (owner_id,key,company_id)
  );
  CREATE TABLE IF NOT EXISTS job_career_pages (
    id uuid PRIMARY KEY, owner_id text NOT NULL, url text NOT NULL, url_key text NOT NULL,
    company text NOT NULL, company_key text NOT NULL, enabled boolean NOT NULL DEFAULT true,
    revision integer NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
  );
  CREATE UNIQUE INDEX IF NOT EXISTS job_career_pages_url ON job_career_pages(owner_id,url_key);
  ALTER TABLE job_postings ADD COLUMN IF NOT EXISTS company_id uuid REFERENCES job_companies(id);
  CREATE INDEX IF NOT EXISTS job_postings_company ON job_postings(owner_id,company_id);
`;

export const companyActions = new Set([
  'companies',
  'company',
  'person_update',
  'draft_prepare',
  'draft_save',
]);

export const applyRequest = (companyId: string) =>
  `Apply for the company I marked no luck\nCompany id: ${companyId}. Follow the job-search guide's apply reference, and ask me before you submit anything.`;

export const automaticApplyRequest = (companyId: string) =>
  `Apply for a company that counts as no luck\nCompany id: ${companyId}. Nod started this chat by itself because the company counts as no luck; nobody asked for it in chat. Follow the job-search guide's apply reference.`;

export type StartWork = (
  client: PoolClient,
  work: { sessionId: string; title: string; brief: string; sourceId: string },
) => Promise<unknown>;

const day = 86_400_000;
const memberId = /^ACoAA[A-Za-z0-9_-]{10,120}$/;
const placeholderCompanies = new Set([
  'anonymous',
  'company confidential',
  'confidential',
  'confidential client',
  'hidden',
  'multiple companies',
  'n a',
  'na',
  'none',
  'not disclosed',
  'not specified',
  'private',
  'tba',
  'tbd',
  'undisclosed',
  'unknown',
  'various',
  'various companies',
]);
const applyState = `CASE WHEN c.apply_session_id IS NULL THEN NULL
  WHEN EXISTS (SELECT 1 FROM tasks t WHERE t.owner_id=c.owner_id AND t.id=c.apply_session_id) THEN 'open'
  WHEN c.apply_started_at>now()-interval '2 minutes' THEN 'starting' ELSE 'lost' END`;
export const applyOpen = `(COALESCE(${applyState}='starting',false) OR EXISTS (SELECT 1 FROM tasks t
  WHERE t.owner_id=c.owner_id AND t.id=c.apply_session_id AND t.state='open'))`;
const applyProgress = `(SELECT CASE WHEN t.state<>'open' THEN 'done'
    WHEN EXISTS (SELECT 1 FROM turns r WHERE r.owner_id=t.owner_id AND r.session_id=t.session_id
      AND r.status IN ('queued','running')) THEN 'working'
    WHEN jsonb_array_length(t.waiting_for)>0 OR t.next_check>now() THEN 'working'
    ELSE 'needs_you' END
  FROM tasks t WHERE t.owner_id=c.owner_id AND t.id=c.apply_session_id)`;
const timeColumn: Record<JobPersonStatus, string> = {
  invited: 'invited_at',
  accepted: 'accepted_at',
  asked: 'asked_at',
  replied: 'replied_at',
  referred: 'referred_at',
  declined: 'declined_at',
};
const stage: Record<JobPersonStatus, number> = {
  invited: 0,
  accepted: 1,
  asked: 2,
  replied: 3,
  referred: 4,
  declined: 3,
};
const peopleOrder: Record<JobPersonStatus, number> = {
  accepted: 0,
  replied: 1,
  asked: 2,
  invited: 3,
  referred: 4,
  declined: 5,
};

export function linkedInPerson(raw: string) {
  const text = raw.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (!/(?:^|\.)linkedin\.com$/.test(url.hostname.toLowerCase().replace(/\.$/, ''))) return null;
  const segment = /^\/in\/([^/]+)\/?/.exec(url.pathname)?.[1];
  if (!segment) return null;
  let slug: string;
  try {
    slug = decodeURIComponent(segment).trim();
  } catch {
    return null;
  }
  if (memberId.test(slug)) return { key: slug, urn: slug };
  if (!/^[\p{L}\p{N}][\p{L}\p{N}_-]{1,99}$/u.test(slug)) return null;
  return { key: slug.toLowerCase(), urn: null };
}

export function memberUrn(raw: string) {
  const id = raw.trim().replace(/^urn:li:(?:fsd_profile|fs_miniProfile|fs_profile|member):/, '');
  return memberId.test(id) ? id : null;
}

const companyPage = (slug: string) =>
  `https://www.linkedin.com/company/${encodeURIComponent(slug)}/`;

export const peopleLink = (slug: string | null, name: string): JobPeopleLink =>
  slug
    ? { url: `${companyPage(slug)}people/`, page: true }
    : {
        url: `https://www.linkedin.com/search/results/companies/?keywords=${encodeURIComponent(name)}`,
        page: false,
      };

type PersonState = {
  status: JobPersonStatus;
  invited_at: string | null;
  asked_at: string | null;
  replied_at?: string | null;
  declined_at: string | null;
  follow_up_at?: string | null;
};
type NoLuckRule = Pick<JobProfile, 'noLuck' | 'waves'> & {
  smallFrom?: number;
  invitingAt?: number;
};
type WaveSettings = NoLuckRule & Pick<JobProfile, 'inviteLimits'>;
export type CompanySettings = WaveSettings & Pick<JobProfile, 'applyLimits'>;

function chanceEnd(person: PersonState, limits: JobProfile['noLuck']) {
  const after = (value: string | null, days: number) =>
    value ? Date.parse(value) + days * day : Number.NaN;
  if (person.status === 'invited') return after(person.invited_at, limits.noAcceptDays);
  if (person.status === 'asked') return after(person.asked_at, limits.noReplyDays);
  if (person.status === 'replied' && person.asked_at)
    return Math.max(
      after(person.replied_at ?? null, limits.noReplyDays),
      person.follow_up_at ? after(person.follow_up_at, limits.noReplyDays) : 0,
    );
  if (person.status === 'declined') return person.declined_at ? Date.parse(person.declined_at) : 0;
  return Number.NaN;
}

export function automaticNoLuck(people: PersonState[], limits: NoLuckRule, now = Date.now()) {
  const since = noLuckFrom(people, limits);
  return since !== null && since <= now ? new Date(since) : null;
}

function noLuckFrom(people: PersonState[], limits: NoLuckRule) {
  if (!people.length || people.some((person) => person.status === 'referred')) return null;
  const last = Math.max(...people.map((person) => chanceEnd(person, limits.noLuck)));
  if (!Number.isFinite(last)) return null;
  const longer = limits.noLuck.noAcceptDays * day;
  return Math.max(
    people.length < limits.waves.max ? Math.max(last, limits.smallFrom ?? 0) + longer : last,
    limits.invitingAt === undefined ? last : limits.invitingAt + longer,
  );
}

export function companyWaves(
  people: PersonState[],
  settings: WaveSettings,
  invites: { today: number; week: number },
  now = Date.now(),
): JobWaves {
  const { size, max } = settings.waves;
  const { daily, weekly } = settings.inviteLimits;
  const invited = people.length;
  const ends = people.map((person) => chanceEnd(person, settings.noLuck));
  const within = ends.filter((end) => !(end <= now));
  const allowance = Math.max(0, Math.min(daily - invites.today, weekly - invites.week));
  const inWave = invited % size;
  const full = invited > 0 && inWave === 0;
  const wave = Math.max(1, Math.ceil(invited / size));
  const base = {
    invited,
    size,
    max,
    today: invites.today,
    week: invites.week,
    daily,
    weekly,
    over:
      invites.today > daily ? ('day' as const) : invites.week > weekly ? ('week' as const) : null,
    until: null,
    owed: people.filter(
      (person, index) =>
        !Number.isFinite(ends[index]!) &&
        (person.status === 'accepted' || person.status === 'replied'),
    ).length,
  };
  const closed = { wave, inWave: full ? size : inWave, left: 0, more: 0 };
  const ending = within.length ? null : noLuckFrom(people, settings);
  const until = ending === null ? null : new Date(ending).toISOString();
  const room = (left: number) => ({ left, more: Math.min(left, allowance) });
  if (people.some((person) => person.status === 'referred'))
    return { ...base, ...closed, state: 'stopped' };
  if (!full && invited < max)
    return {
      ...base,
      state: 'open',
      wave: Math.floor(invited / size) + 1,
      inWave,
      until,
      ...room(Math.min(size - inWave, max - invited)),
    };
  if (within.length)
    return {
      ...base,
      ...closed,
      state: 'waiting',
      until: within.every(Number.isFinite) ? new Date(Math.max(...within)).toISOString() : null,
    };
  if (invited < max)
    return {
      ...base,
      state: 'next',
      wave: wave + 1,
      inWave: 0,
      until,
      ...room(Math.min(size, max - invited)),
    };
  return { ...base, ...closed, state: 'done' };
}

export function localDayStart(timeZone: string, at: Date, daysBack = 0) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
    second: 'numeric',
  });
  const parts = (time: number) =>
    Object.fromEntries(
      format
        .formatToParts(time)
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, Number(part.value)]),
    ) as Record<'year' | 'month' | 'day' | 'hour' | 'minute' | 'second', number>;
  const offset = (time: number) => {
    const local = parts(time);
    return (
      Date.UTC(
        local.year,
        local.month - 1,
        local.day,
        local.hour % 24,
        local.minute,
        local.second,
      ) -
      Math.floor(time / 1000) * 1000
    );
  };
  const today = parts(at.getTime());
  const target = Date.UTC(today.year, today.month - 1, today.day - daysBack);
  const day = new Date(target);
  const first = target - offset(target);
  const starts = [first, target - offset(first)].filter((time) => {
    const local = parts(time);
    return (
      local.year === day.getUTCFullYear() &&
      local.month === day.getUTCMonth() + 1 &&
      local.day === day.getUTCDate()
    );
  });
  return new Date(starts.length ? Math.min(...starts) : target - offset(first));
}

function keyOf(name: string) {
  const key = companyKey(clean(name, 160));
  return placeholderCompanies.has(key) ? '' : key;
}

function shortName(name: string) {
  const short = clean(name, 160).split(/,\s+(?:now|formerly)\s+|\s+\(/i)[0]!;
  const key = keyOf(short);
  return key && key !== keyOf(name) ? { name: short, key } : null;
}

export const spokenCompany = (name: string) => shortName(name)?.name ?? name;

const slugKey = (slug: string) => `linkedin:${slug}`;

export async function companyNamed(client: Query, ownerId: string, name: string, slug?: string) {
  const key = keyOf(name);
  const { rows } = await client.query<{ id: string; exact: boolean }>(
    `SELECT c.id,k.key=$2 AS exact FROM (SELECT id,key,true AS own FROM job_companies WHERE owner_id=$1 AND key=ANY($3::text[])
       UNION ALL SELECT company_id,key,false FROM job_company_aliases WHERE owner_id=$1 AND key=ANY($3::text[])) k
     JOIN job_companies c ON c.id=k.id
     WHERE ((k.own AND k.key=$2) OR $4::text IS NULL OR c.linkedin_slug IS NULL OR c.linkedin_slug=$4)
       AND NOT EXISTS (SELECT 1 FROM job_company_apart a WHERE a.owner_id=$1 AND a.key=$2 AND a.company_id=c.id)
     ORDER BY k.key=$2 DESC,k.own DESC LIMIT 1`,
    [ownerId, key, [key, shortName(name)?.key ?? key], slug ?? null],
  );
  return rows[0];
}

async function addAlias(
  client: Query,
  ownerId: string,
  companyId: string,
  alias: { name: string; key: string },
) {
  await client.query(
    `INSERT INTO job_company_aliases(owner_id,key,name,company_id) SELECT $1,$2,$3,$4
     WHERE NOT EXISTS (SELECT 1 FROM job_companies WHERE owner_id=$1 AND key=$2)
       AND NOT EXISTS (SELECT 1 FROM job_company_apart WHERE owner_id=$1 AND key=$2 AND company_id=$4)
     ON CONFLICT DO NOTHING`,
    [ownerId, alias.key, alias.name, companyId],
  );
}

export const usableCompany = keyOf;

export async function knownCompanyName(client: Query, ownerId: string, name: string) {
  const known = await companyNamed(client, ownerId, name);
  if (!known) return undefined;
  return (
    await client.query<{ name: string }>(
      'SELECT name FROM job_companies WHERE owner_id=$1 AND id=$2',
      [ownerId, known.id],
    )
  ).rows[0]?.name;
}

export async function ensureCompany(client: Query, ownerId: string, name: string, slug?: string) {
  const display = clean(name, 160);
  const key = keyOf(display);
  if (!key) return null;
  const short = shortName(display);
  const known = await companyNamed(client, ownerId, display, slug);
  if (known) {
    if (!known.exact) await addAlias(client, ownerId, known.id, { name: display, key });
    return known.id;
  }
  const added = await client.query<{ id: string }>(
    `INSERT INTO job_companies(id,owner_id,name,key) VALUES($1,$2,$3,$4)
     ON CONFLICT (owner_id,key) DO NOTHING RETURNING id`,
    [randomUUID(), ownerId, display, key],
  );
  const id = added.rows[0]?.id ?? (await companyNamed(client, ownerId, display, slug))?.id ?? null;
  await client.query('DELETE FROM job_company_aliases WHERE owner_id=$1 AND key=$2', [
    ownerId,
    key,
  ]);
  if (id && short) await addAlias(client, ownerId, id, short);
  return id;
}

export async function aliasCompanies(client: Query, ownerId: string) {
  const { rows } = await client.query<{ id: string; name: string }>(
    'SELECT id,name FROM job_companies WHERE owner_id=$1 ORDER BY created_at,id',
    [ownerId],
  );
  for (const row of rows) {
    const short = shortName(row.name);
    if (short) await addAlias(client, ownerId, row.id, short);
  }
}

export async function linkPostings(client: Query, ownerId: string) {
  const { rows } = await client.query<{ id: string; company: string }>(
    `SELECT id,company FROM job_postings WHERE owner_id=$1 AND company_id IS NULL AND company<>''
     ORDER BY first_seen_at,id`,
    [ownerId],
  );
  const groups = new Map<string, { name: string; ids: string[] }>();
  for (const row of rows) {
    const key = keyOf(row.company);
    if (!key) continue;
    const group = groups.get(key) ?? { name: row.company, ids: [] };
    group.ids.push(row.id);
    groups.set(key, group);
  }
  let linked = 0;
  for (const group of groups.values()) {
    const id = await ensureCompany(client, ownerId, group.name);
    if (!id) continue;
    const result = await client.query(
      'UPDATE job_postings SET company_id=$3 WHERE owner_id=$1 AND id=ANY($2::uuid[]) AND company_id IS NULL',
      [ownerId, group.ids, id],
    );
    linked += result.rowCount ?? 0;
  }
  return linked;
}

const text = (max: number) =>
  z
    .string()
    .max(4000)
    .transform((value) => clean(value, max));
const companyName = z
  .string()
  .max(1000)
  .transform((value) => clean(value, 160))
  .pipe(z.string().min(1, 'needs a company name'));
const when = z.iso.datetime({ offset: true }).refine(
  (value) => {
    const time = Date.parse(value);
    return time <= Date.now() + 5 * 60_000 && time >= Date.now() - 3 * 365 * day;
  },
  { message: 'needs a time in the last three years, not in the future' },
);
const personFields = {
  name: text(160).optional(),
  headline: text(300).optional(),
  language: z.union([languageTag, z.literal('')]).optional(),
  status: z.enum(jobPersonStatuses).optional(),
};
const personEntry = z
  .object({
    id: z.uuid().optional(),
    profileUrl: z.string().trim().min(1).max(2048).optional(),
    memberUrn: z.string().trim().min(1).max(200).optional(),
    company: companyName.optional(),
    companyId: z.uuid().optional(),
    at: when.optional(),
    undo: z.boolean().optional(),
    opening: openingChoice.optional(),
    ...personFields,
  })
  .strict()
  .refine((entry) => entry.id !== undefined || entry.profileUrl !== undefined, {
    message: 'Each person needs profileUrl, or their id from jobs company.',
  })
  .refine((entry) => entry.company === undefined || entry.companyId === undefined, {
    message: 'Give company or companyId, not both.',
  });
type PersonEntry = z.infer<typeof personEntry>;
const newPerson = z
  .object({
    profileUrl: z.string().trim().min(1).max(2048),
    company: companyName.optional(),
    companyId: z.uuid().optional(),
    name: personFields.name,
    status: z.enum(['invited', 'accepted']).optional(),
    accept: z.uuid().optional(),
  })
  .strict()
  .refine((entry) => (entry.company === undefined) !== (entry.companyId === undefined), {
    message: 'Enter the company they work at.',
  });
type PersonChange = {
  name?: string | undefined;
  headline?: string | undefined;
  language?: string | undefined;
  status?: JobPersonStatus | undefined;
  opening?: JobOpeningChoice | undefined;
};
type LinkedInCompany = { slug?: string; name?: string };
type SeenPerson = { profileUrl: string; memberUrn?: string; name: string; headline: string };

const toolInput = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('companies'),
      filter: z.enum(jobCompanyFilters).optional(),
      search: z.string().trim().min(1).max(80).optional(),
      limit: z.int().min(1).max(200).optional(),
    })
    .strict(),
  z.object({ action: z.literal('company'), id: z.uuid() }).strict(),
  z
    .object({
      action: z.literal('person_update'),
      people: z.array(personEntry).min(1).max(50),
    })
    .strict(),
  z
    .object({
      action: z.literal('draft_prepare'),
      personId: z.uuid(),
      postingId: z.uuid().optional(),
      programme: text(160).optional(),
      track: text(160).optional(),
      role: text(160).optional(),
      language: z.union([languageTag, z.literal('')]).optional(),
      replace: z.boolean().optional(),
    })
    .strict(),
  z
    .object({
      action: z.literal('draft_save'),
      personId: z.uuid(),
      text: z.string().max(8000),
      changes: z.string().max(1000).optional(),
      revision: z.int().min(0),
      replace: z.boolean().optional(),
    })
    .strict(),
]);
type DraftRequest = Extract<z.infer<typeof toolInput>, { action: 'draft_prepare' }>;

type CompanyRow = {
  id: string;
  name: string;
  linkedin_slug: string | null;
  careers_url: string | null;
  status: JobNoLuckChoice;
  no_luck_at: Date | null;
  no_luck_by: 'owner' | 'rule' | null;
  inviting_at: Date | null;
  apply_session_id: string | null;
  apply_state: 'open' | 'starting' | 'lost' | null;
  apply_progress: 'working' | 'needs_you' | 'done' | null;
  apply_by: 'owner' | 'rule' | null;
  revision: number;
  updated_at: Date;
  open: number;
  best: number | null;
  people: PersonState[];
  active: Date | null;
  aliases: string[];
};
type PersonRow = {
  id: string;
  company_id: string;
  profile_key: string;
  member_urn: string | null;
  name: string;
  headline: string;
  language: string;
  status: JobPersonStatus;
  draft: string;
  draft_revision: number;
  draft_state: NonNullable<JobPerson['draftInfo']>['state'] | null;
  draft_reason: string;
  draft_note: string;
  draft_language: string;
  draft_language_by: NonNullable<JobPerson['draftInfo']>['languageBy'];
  draft_template_revision: number | null;
  draft_missing: string[];
  draft_at: Date | null;
  draft_edited_by: 'owner' | 'nod' | null;
  follow_up: 'done' | 'dismissed' | null;
  follow_up_at: Date | null;
  opening: unknown;
  revision: number;
  created_at: Date;
  updated_at: Date;
} & Record<`${JobPersonStatus}_at`, Date | null>;
type Show = {
  draft: Awaited<ReturnType<JobDrafts['viewer']>>;
  opening: Awaited<ReturnType<JobOpenings['viewer']>>;
  followUpDays: number;
};
type Summary = { company: JobCompany; filters: Set<JobCompanyFilter>; active: number };

function noLuckOf(row: CompanyRow, rule: Date | null): JobNoLuck {
  if (row.status === 'no_luck')
    return {
      value: true,
      by: row.no_luck_by ?? 'owner',
      since: row.no_luck_at?.toISOString() ?? null,
      choice: 'no_luck',
    };
  if (row.status === 'auto' && rule)
    return { value: true, by: 'rule', since: rule.toISOString(), choice: 'auto' };
  return { value: false, by: null, since: null, choice: row.status };
}

function personView(row: PersonRow, show: Show): JobPerson {
  const times = Object.fromEntries(
    jobPersonStatuses.flatMap((status) => {
      const at = row[`${status}_at`];
      return at ? [[status, at.toISOString()]] : [];
    }),
  ) as JobPerson['times'];
  const draftInfo = show.draft(row);
  return {
    id: row.id,
    companyId: row.company_id,
    name: row.name,
    headline: row.headline,
    language: row.language,
    profileKey: row.profile_key,
    profileUrl: linkedInProfileUrl(row.profile_key),
    messageUrl: row.member_urn ? linkedInMessageUrl(row.member_urn) : null,
    status: row.status,
    statusAt: times[row.status] ?? null,
    times,
    opening: show.opening(row.opening),
    draft: draftInfo?.text ?? row.draft,
    draftRevision: row.draft_revision,
    draftInfo,
    revision: row.revision,
    updatedAt: row.updated_at.toISOString(),
    followUp: followUpOf(row, show.followUpDays),
  };
}

const toolCompany = <T extends Pick<JobCompany, 'linkedinUrl' | 'peopleLink'>>({
  linkedinUrl: _page,
  peopleLink: _people,
  ...company
}: T) => company;
const toolOpening = (opening: JobPerson['opening']) =>
  opening && { by: opening.by, name: opening.name, ...opening.choice };
const toolPerson = ({ profileUrl: _profile, messageUrl: _message, ...person }: JobPerson) => ({
  ...person,
  opening: toolOpening(person.opening),
});
const openingKey = (value: unknown) => JSON.stringify(savedOpening(value));

const byActivity = (a: Summary, b: Summary) =>
  b.active - a.active ||
  (b.company.bestScore ?? -1) - (a.company.bestScore ?? -1) ||
  b.company.openPostings - a.company.openPostings ||
  a.company.name.localeCompare(b.company.name);

export function createJobCompanies(options: {
  pool: Pool;
  ownerId: string;
  settings: (client: Query) => Promise<CompanySettings>;
  timeZone: () => Promise<string>;
  followUpDays: (client: Query) => Promise<number>;
  drafts: JobDrafts;
  openings: JobOpenings;
  postings: (client: Query, companyId: string) => Promise<JobPosting[]>;
  removePostings: (client: Query, ids: string[]) => Promise<number>;
  startChat?: (text: string, attachments: [], sessionId: string) => Promise<unknown>;
  continueChat?: (text: string, sessionId: string) => Promise<'sent' | 'waiting' | 'empty'>;
  turnWrite: <T>(
    turn: TurnRef,
    operation: (client: PoolClient) => Promise<T>,
    signal?: AbortSignal,
  ) => Promise<T>;
  owned: <T>(operation: (client: PoolClient) => Promise<T>) => Promise<T>;
  changed: () => void;
}) {
  const { pool, ownerId } = options;
  const viewer = async (client: Query, companyId?: string): Promise<Show> => ({
    draft: await options.drafts.viewer(client),
    opening: await options.openings.viewer(client, companyId),
    followUpDays: await options.followUpDays(client),
  });

  async function inviteCounts(client: Query) {
    const zone = await options.timeZone();
    const now = new Date();
    const { rows } = await client.query<{ today: number; week: number }>(
      `SELECT count(*) FILTER (WHERE at>=$2)::int AS today,count(*) FILTER (WHERE at>=$3)::int AS week
       FROM (SELECT invited_at AS at FROM job_people WHERE owner_id=$1
         UNION ALL SELECT created_at FROM job_events WHERE owner_id=$1 AND kind='deleted_invite') sent`,
      [ownerId, localDayStart(zone, now), localDayStart(zone, now, 6)],
    );
    return rows[0] ?? { today: 0, week: 0 };
  }

  async function summaries(client: Query, filter: { id?: string; search?: string } = {}) {
    const settings = await options.settings(client);
    const invites = await inviteCounts(client);
    const search = filter.search?.toLowerCase() ?? null;
    const { rows } = await client.query<CompanyRow>(
      `SELECT c.id,c.name,c.linkedin_slug,${careersUrl} AS careers_url,c.status,c.no_luck_at,c.no_luck_by,c.inviting_at,c.apply_session_id,
         c.apply_by,c.revision,c.updated_at,
         ${applyState} AS apply_state,${applyProgress} AS apply_progress,
         p.open,p.best,COALESCE(f.people,'[]') AS people,f.active,
         ARRAY(SELECT a.name FROM job_company_aliases a WHERE a.company_id=c.id AND ${namedAlias} ORDER BY a.name) AS aliases
       FROM job_companies c
       LEFT JOIN LATERAL (SELECT count(*)::int AS open,max(j.score) AS best FROM job_postings j
         WHERE j.owner_id=c.owner_id AND j.company_id=c.id AND j.status IN ('new','shortlisted')
           AND j.closed_at IS NULL) p ON true
       LEFT JOIN LATERAL (SELECT json_agg(json_build_object('status',e.status,'invited_at',COALESCE(e.invited_at,e.created_at),
           'asked_at',e.asked_at,'replied_at',e.replied_at,'declined_at',e.declined_at,'follow_up_at',e.follow_up_at)) AS people,max(e.updated_at) AS active
         FROM job_people e WHERE e.owner_id=c.owner_id AND e.company_id=c.id) f ON true
       WHERE c.owner_id=$1 AND ($2::uuid IS NULL OR c.id=$2)
         AND ($3::text IS NULL OR strpos(lower(c.name),$3)>0 OR ($4<>'' AND (strpos(c.key,$4)>0
           OR EXISTS (SELECT 1 FROM job_company_aliases a WHERE a.company_id=c.id AND ${namedAlias} AND strpos(a.key,$4)>0))))`,
      [ownerId, filter.id ?? null, search, search ? companyKey(search) : ''],
    );
    const now = Date.now();
    const replies = await companyReplies(
      client,
      ownerId,
      rows.map((row) => row.id),
      await options.followUpDays(client),
    );
    const list = rows.map((row): Summary => {
      const reply = replies.get(row.id);
      const limits = {
        ...settings,
        ...(row.inviting_at ? { invitingAt: row.inviting_at.getTime() } : {}),
      };
      const rule = row.status === 'auto' ? automaticNoLuck(row.people, limits, now) : null;
      const noLuck = noLuckOf(row, rule);
      const paced = companyWaves(row.people, limits, invites, now);
      const waves =
        row.status !== 'auto' && paced.state !== 'waiting' ? { ...paced, until: null } : paced;
      const statuses = new Set(row.people.map((person) => person.status));
      const filters = new Set<JobCompanyFilter>();
      if (row.people.length || row.open || row.status !== 'auto') filters.add('all');
      if (noLuck.value) filters.add('no_luck');
      else {
        if (statuses.has('invited')) filters.add('waiting');
        if (statuses.has('accepted')) filters.add('to_ask');
        if (statuses.has('asked')) filters.add('asked');
        if (waves.state === 'next') filters.add('next_wave');
      }
      if (statuses.has('replied') || reply?.outcome) filters.add('replied').add('all');
      const count = (from: number) =>
        row.people.filter((person) => stage[person.status] >= from).length;
      const active = Math.max(
        row.active?.getTime() ?? 0,
        row.status === 'auto' ? 0 : row.updated_at.getTime(),
      );
      return {
        filters,
        active,
        company: {
          id: row.id,
          name: row.name,
          aliases: row.aliases,
          linkedinUrl: row.linkedin_slug ? companyPage(row.linkedin_slug) : null,
          peopleLink: peopleLink(row.linkedin_slug, row.name),
          careersUrl: row.careers_url,
          openPostings: row.open,
          bestScore: row.best,
          counts: {
            invited: row.people.length,
            accepted: count(1),
            asked: count(2),
            replied: count(3),
            referred: row.people.filter((person) => person.status === 'referred').length,
          },
          noLuck,
          applyChat:
            row.apply_session_id && row.apply_state
              ? {
                  id: row.apply_session_id,
                  state: row.apply_state,
                  progress: row.apply_progress,
                  by: row.apply_by,
                }
              : null,
          waves,
          revision: row.revision,
          lastActivityAt: active ? new Date(active).toISOString() : null,
          outcome: reply?.outcome ?? null,
          followUps: reply?.followUps ?? 0,
        },
      };
    });
    return {
      list,
      limits: { ...settings.noLuck, waves: settings.waves, apply: settings.applyLimits },
      invites: { ...invites, ...settings.inviteLimits },
    };
  }

  async function companies(
    client: Query,
    query: { filter?: JobCompanyFilter; search?: string; limit?: number },
  ): Promise<JobCompaniesView> {
    const { list, limits, invites } = await summaries(client, { search: query.search });
    const counts = Object.fromEntries(jobCompanyFilters.map((name) => [name, 0])) as Record<
      JobCompanyFilter,
      number
    >;
    for (const entry of list) for (const name of entry.filters) counts[name]++;
    const chosen = list.filter((entry) => entry.filters.has(query.filter ?? 'all'));
    chosen.sort(byActivity);
    return {
      companies: chosen.slice(0, query.limit ?? 100).map((entry) => entry.company),
      total: chosen.length,
      counts,
      limits,
      invites,
    };
  }

  async function personRows(client: Query, companyId: string) {
    const { rows } = await client.query<PersonRow>(
      'SELECT * FROM job_people WHERE owner_id=$1 AND company_id=$2',
      [ownerId, companyId],
    );
    return rows.sort(
      (a, b) =>
        peopleOrder[a.status] - peopleOrder[b.status] ||
        b.updated_at.getTime() - a.updated_at.getTime() ||
        a.id.localeCompare(b.id),
    );
  }

  async function company(client: Query, id: string): Promise<JobCompanyView> {
    const { list, limits } = await summaries(client, { id: parse(z.uuid(), id, 'The company id') });
    const found = list[0];
    if (!found) throw failure('Company not found.', 404);
    const show = await viewer(client, found.company.id);
    const people = (await personRows(client, found.company.id)).map((row) => personView(row, show));
    const referred = people.some((person) => person.status === 'referred');
    return {
      ...found.company,
      opening: show.opening(await options.openings.forCompany(client, found.company.id)),
      openings: await options.openings.choices(client, found.company.id),
      people: referred ? people.map((person) => ({ ...person, followUp: null })) : people,
      postings: await options.postings(client, found.company.id),
      limits,
    };
  }

  async function onePerson(client: Query, id: string) {
    const row = (
      await client.query<PersonRow>(
        'SELECT * FROM job_people WHERE owner_id=$1 AND id=$2 FOR UPDATE',
        [ownerId, parse(z.uuid(), id, 'The person id')],
      )
    ).rows[0];
    if (!row) throw failure('Person not found.', 404);
    return row;
  }

  async function companyFor(client: Query, entry: PersonEntry, label: string) {
    if (entry.companyId) {
      const found = await client.query('SELECT 1 FROM job_companies WHERE owner_id=$1 AND id=$2', [
        ownerId,
        entry.companyId,
      ]);
      if (!found.rowCount)
        throw failure(`${label}: no company has the id ${entry.companyId}.`, 404);
      return entry.companyId;
    }
    if (entry.company === undefined) return undefined;
    const id = await ensureCompany(client, ownerId, entry.company);
    if (!id)
      throw failure(
        `${label}: "${entry.company}" isn't a company name Nod can use. Ask the owner which company it is.`,
      );
    return id;
  }

  async function write<T>(
    label: string,
    keys: { profile: string; urn: string | null },
    run: () => Promise<T>,
  ) {
    try {
      return await run();
    } catch (error) {
      const { code, constraint } = error as { code?: unknown; constraint?: unknown };
      if (code === '23505')
        throw failure(
          `${label}: another person in the job search already has ${constraint === 'job_people_member' ? `the member id ${keys.urn}` : `the profile ${keys.profile}`}.`,
          409,
        );
      throw error;
    }
  }

  async function change(
    client: Query,
    current: PersonRow,
    next: Partial<Pick<PersonRow, 'company_id' | 'profile_key' | 'member_urn'>> & {
      name?: string;
      headline?: string;
      language?: string;
      status?: JobPersonStatus;
      at?: string;
      opening?: StoredOpening | null;
      fromAccept?: boolean;
    },
    label: string,
    replaceEdits = false,
  ) {
    const status = next.status ?? current.status;
    const elsewhere = next.company_id !== undefined && next.company_id !== current.company_id;
    const opening =
      next.opening !== undefined
        ? next.opening
        : elsewhere && stage[status] <= stage.accepted
          ? await options.openings.forCompany(client, next.company_id!)
          : savedOpening(current.opening);
    const reopened = openingKey(opening) !== openingKey(current.opening);
    const stamp = status !== current.status || next.at !== undefined;
    const fields = {
      company_id: next.company_id ?? current.company_id,
      profile_key: next.profile_key ?? current.profile_key,
      member_urn: next.member_urn ?? current.member_urn,
      name: next.name || current.name,
      headline: next.headline || current.headline,
      language: next.language ?? current.language,
    };
    const differs = Object.entries(fields).some(
      ([key, value]) => current[key as keyof typeof fields] !== value,
    );
    if (!stamp && !differs && !reopened) return current;
    const column = timeColumn[status];
    const later = laterStatuses(status);
    const undone = later.includes(current.status) ? later.map((name) => timeColumn[name]) : [];
    const cleared = [
      ...undone,
      ...(undone.includes('asked_at') ? ['follow_up', 'follow_up_at'] : []),
    ];
    const original = !undone.length
      ? 'now()'
      : status === 'invited'
        ? column
        : stage[status] === stage[current.status]
          ? `${column},now()`
          : `${column},LEAST(${undone.join(',')}),now()`;
    return write(label, { profile: fields.profile_key, urn: fields.member_urn }, async () => {
      await client.query(
        `UPDATE job_people SET company_id=$3,profile_key=$4,member_urn=$5,name=$6,headline=$7,language=$8,status=$9,opening=$12,
           ${column}=CASE WHEN $10 THEN COALESCE($11::timestamptz,${original}) ELSE ${column} END,
           ${cleared.map((name) => `${name}=NULL,`).join('')}revision=revision+1,updated_at=now()
         WHERE owner_id=$1 AND id=$2`,
        [
          ownerId,
          current.id,
          fields.company_id,
          fields.profile_key,
          fields.member_urn,
          fields.name,
          fields.headline,
          fields.language,
          status,
          stamp,
          next.at ?? null,
          opening && JSON.stringify(opening),
        ],
      );
      if (undone.includes('accepted_at')) await options.drafts.unaccepted(client, current.id);
      const after = await onePerson(client, current.id);
      if (current.status === 'invited' && after.status === 'accepted' && !next.fromAccept)
        await forgetAccept(client, ownerId, after);
      const accepted = after.status === 'accepted' && current.status !== 'accepted';
      const moved = (reopened || elsewhere) && stage[after.status] <= stage.accepted;
      if (
        (moved || after.language !== current.language) &&
        (after.draft || after.draft_state || (after.status === 'accepted' && !accepted))
      )
        await options.drafts.changed(client, after.id, { replace: replaceEdits, moved });
      if (accepted) await options.drafts.accepted(client, after.id);
      return onePerson(client, current.id);
    });
  }

  async function merge(
    client: Query,
    rows: PersonRow[],
    wanted: { key?: string; urn: string | null; id?: string },
    label: string,
  ) {
    const readable = new Set(
      [...rows.map((row) => row.profile_key), wanted.key ?? ''].filter(
        (key) => key && !memberId.test(key),
      ),
    );
    const urns = new Set(
      [
        ...rows.flatMap((row) => [
          row.member_urn,
          memberId.test(row.profile_key) ? row.profile_key : null,
        ]),
        wanted.urn,
      ].filter((urn): urn is string => Boolean(urn)),
    );
    if (readable.size > 1 || urns.size > 1) {
      const first =
        rows.find((row) => row.id === wanted.id) ??
        rows.find((row) => row.profile_key === wanted.key) ??
        rows[0]!;
      const other = rows.find((row) => row.id !== first.id)!;
      const clash =
        other.profile_key === wanted.key
          ? `the profile ${wanted.key}`
          : wanted.urn && (other.member_urn === wanted.urn || other.profile_key === wanted.urn)
            ? `the member id ${wanted.urn}`
            : `the profile ${other.profile_key}`;
      throw failure(
        `${label}: ${clash} belongs to another person (${other.id}), whose profile or member id differs from this one. Ask the owner which is right, then change one of them by its id.`,
        409,
      );
    }
    const [keep, drop] = [...rows].sort(
      (a, b) =>
        Number(memberId.test(a.profile_key)) - Number(memberId.test(b.profile_key)) ||
        a.created_at.getTime() - b.created_at.getTime(),
    ) as [PersonRow, PersonRow];
    const status =
      jobStatusOrder.indexOf(drop.status) > jobStatusOrder.indexOf(keep.status)
        ? drop.status
        : keep.status;
    await client.query(
      `UPDATE job_people k SET draft=d.draft,draft_revision=GREATEST(k.draft_revision,d.draft_revision),
         draft_state=d.draft_state,draft_reason=d.draft_reason,draft_note=d.draft_note,
         draft_language=d.draft_language,draft_language_by=d.draft_language_by,
         draft_template_revision=d.draft_template_revision,draft_missing=d.draft_missing,
         draft_at=d.draft_at,draft_edited_by=d.draft_edited_by
       FROM job_people d WHERE k.owner_id=$1 AND k.id=$2 AND d.owner_id=$1 AND d.id=$3 AND k.draft=''
         AND (d.draft<>'' OR (k.draft_state IS NULL AND d.draft_state IS NOT NULL))`,
      [ownerId, keep.id, drop.id],
    );
    await client.query(
      `INSERT INTO job_events(id,owner_id,kind,source,source_ref,person_id,detail,created_at)
       SELECT gen_random_uuid(),owner_id,kind,source,$2,$4::uuid,detail,created_at FROM job_events
       WHERE owner_id=$1 AND source IN ('draft','accept','accept-missing') AND source_ref=$3
       ON CONFLICT (owner_id,source,source_ref) DO NOTHING`,
      [ownerId, keep.id, drop.id, keep.id],
    );
    await client.query('DELETE FROM job_people WHERE owner_id=$1 AND id=$2', [ownerId, drop.id]);
    const openings = [keep, drop].flatMap((row) => savedOpening(row.opening) ?? []);
    const opening = openings.find((entry) => entry.by === 'owner') ?? openings[0];
    await client.query(
      `UPDATE job_people SET opening=$17,profile_key=$3,member_urn=$4,status=$5,
         invited_at=LEAST(invited_at,$6::timestamptz),accepted_at=LEAST(accepted_at,$7::timestamptz),
         asked_at=LEAST(asked_at,$8::timestamptz),replied_at=LEAST(replied_at,$9::timestamptz),
         referred_at=LEAST(referred_at,$10::timestamptz),declined_at=LEAST(declined_at,$11::timestamptz),
         name=CASE WHEN name='' THEN $12 ELSE name END,headline=CASE WHEN headline='' THEN $13 ELSE headline END,
         language=CASE WHEN language='' THEN $14 ELSE language END,
         created_at=LEAST(created_at,$15::timestamptz),revision=GREATEST(revision,$16)+1,updated_at=now()
       WHERE owner_id=$1 AND id=$2`,
      [
        ownerId,
        keep.id,
        [...readable][0] ?? keep.profile_key,
        [...urns][0] ?? null,
        status,
        ...jobPersonStatuses.map((name) => drop[`${name}_at`]),
        drop.name,
        drop.headline,
        drop.language,
        drop.created_at,
        drop.revision,
        opening ? JSON.stringify(opening) : null,
      ],
    );
    await options.drafts.resume(client, keep.id);
    return onePerson(client, keep.id);
  }

  async function savePerson(client: Query, entry: PersonEntry, label: string, fromAccept = false) {
    const profile = entry.profileUrl === undefined ? undefined : linkedInPerson(entry.profileUrl);
    if (profile === null)
      throw failure(
        `${label}: profileUrl needs a LinkedIn profile link such as https://www.linkedin.com/in/example-name.`,
      );
    const urn = entry.memberUrn === undefined ? undefined : memberUrn(entry.memberUrn);
    if (urn === null) throw failure(`${label}: memberUrn isn't a LinkedIn member id.`);
    const member = urn ?? profile?.urn ?? null;
    const byId = entry.id ? await onePerson(client, entry.id) : undefined;
    const matched = (
      await client.query<PersonRow>(
        `SELECT * FROM job_people WHERE owner_id=$1
           AND (profile_key=$2 OR ($3::text IS NOT NULL AND (member_urn=$3 OR profile_key=$3)))
         ORDER BY created_at,id FOR UPDATE`,
        [ownerId, profile?.key ?? null, member],
      )
    ).rows;
    const found = [
      ...new Map([...(byId ? [byId] : []), ...matched].map((row) => [row.id, row])).values(),
    ];
    if (found.length > 2)
      throw failure(
        `${label}: that profile and member id belong to different people (${found.map((row) => row.id).join(', ')}). Ask the owner which is right, then change them by their ids.`,
        409,
      );
    const current =
      found.length === 2
        ? await merge(client, found, { key: profile?.key, urn: member, id: entry.id }, label)
        : found[0];
    const companyId = await companyFor(client, entry, label);
    if (current) {
      if (entry.status && stage[entry.status] < stage[current.status] && !entry.undo)
        throw failure(
          `${label}: this person is already ${current.status}, which is further than ${entry.status}, so nothing was saved. Leave status out to change anything else about them. Only when the owner says ${current.status} was a mistake, send undo: true too; it clears the later dates, the follow-up and the prepared message.`,
          409,
        );
      const readable = !memberId.test(current.profile_key);
      const opening =
        entry.opening &&
        (await options.openings.chosen(client, companyId ?? current.company_id, entry.opening));
      return {
        created: false,
        row: await change(
          client,
          current,
          {
            ...(companyId ? { company_id: companyId } : {}),
            ...(profile && !(profile.urn && readable) ? { profile_key: profile.key } : {}),
            ...(member ? { member_urn: member } : {}),
            name: entry.name,
            headline: entry.headline,
            language: entry.language,
            status: entry.status,
            at: entry.at,
            opening,
          },
          label,
        ),
      };
    }
    if (!companyId)
      throw failure(
        `${label}: a new person needs their company. Ask the owner which company they work at if it isn't clear.`,
      );
    const status = entry.status ?? 'invited';
    const id = randomUUID();
    const opening = entry.opening
      ? await options.openings.chosen(client, companyId, entry.opening)
      : await options.openings.forCompany(client, companyId);
    await write(label, { profile: profile!.key, urn: member }, () =>
      client.query(
        `INSERT INTO job_people(id,owner_id,company_id,profile_key,member_urn,name,headline,language,status,opening,${timeColumn[status]})
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$11,COALESCE($10::timestamptz,now()))`,
        [
          id,
          ownerId,
          companyId,
          profile!.key,
          member,
          entry.name ?? '',
          entry.headline ?? '',
          entry.language ?? '',
          status,
          entry.at ?? null,
          opening && JSON.stringify(opening),
        ],
      ),
    );
    if (status === 'accepted') {
      if (!fromAccept) await forgetAccept(client, ownerId, await onePerson(client, id));
      await options.drafts.accepted(client, id);
    }
    return { created: true, row: await onePerson(client, id) };
  }

  async function addPerson(client: Query, { accept, ...input }: z.infer<typeof newPerson>) {
    const profile = linkedInPerson(input.profileUrl);
    if (!profile)
      throw failure(
        "That isn't a LinkedIn profile link. Copy it from the person's profile, such as https://www.linkedin.com/in/example-name.",
      );
    const known = (
      await client.query<{ name: string; company: string; status: JobPersonStatus }>(
        `SELECT COALESCE(NULLIF(p.name,''),p.profile_key) AS name,c.name AS company,p.status FROM job_people p
         JOIN job_companies c ON c.owner_id=p.owner_id AND c.id=p.company_id
         WHERE p.owner_id=$1 AND (p.profile_key=$2 OR p.member_urn=$3) LIMIT 1`,
        [ownerId, profile.key, profile.urn],
      )
    ).rows[0];
    if (known)
      throw failure(
        `${known.name} is already in your list, at ${known.company} (${known.status}). Change them there.`,
        409,
      );
    if (input.company && !keyOf(input.company))
      throw failure(`"${input.company}" isn't a company name Nod can use. Enter the real one.`);
    const accepted = accept
      ? { status: 'accepted' as const, at: await takeAccept(client, ownerId, accept) }
      : {};
    const { row } = await savePerson(
      client,
      { ...input, ...accepted },
      'The person',
      Boolean(accept),
    );
    return personView(row, await viewer(client));
  }

  async function updatePeople(turn: TurnRef, entries: PersonEntry[], signal?: AbortSignal) {
    return options.turnWrite(
      turn,
      async (client) => {
        if ((await rootedIn(client, ownerId, turn)) !== 'owner')
          throw failure(
            'Only work started by an owner message can add or change people in the job search.',
            403,
          );
        const saved = [];
        for (const [index, entry] of entries.entries()) {
          const { created, row: written } = await savePerson(client, entry, `people.${index}`);
          const row = await onePerson(client, written.id);
          const name = (
            await client.query<{ name: string }>(
              'SELECT name FROM job_companies WHERE owner_id=$1 AND id=$2',
              [ownerId, row.company_id],
            )
          ).rows[0]?.name;
          saved.push({
            ...toolPerson(personView(row, await viewer(client))),
            company: name ?? '',
            created,
          });
        }
        return { saved };
      },
      signal,
    );
  }

  async function ownerWork<T>(
    turn: TurnRef,
    what: string,
    operation: (client: PoolClient) => Promise<T>,
    signal?: AbortSignal,
  ) {
    return options.turnWrite(
      turn,
      async (client) => {
        if ((await rootedIn(client, ownerId, turn)) !== 'owner')
          throw failure(`Only work started by an owner message can ${what}.`, 403);
        return operation(client);
      },
      signal,
    );
  }

  async function draftResult(client: Query, id: string, extra: Record<string, unknown>) {
    const row = await onePerson(client, id);
    const view = personView(row, await viewer(client));
    const waves = (await summaries(client, { id: row.company_id })).list[0]?.company.waves;
    const draft = view.draftInfo;
    return {
      ...extra,
      person: toolPerson(view),
      draftRevision: row.draft_revision,
      ...(draft
        ? {
            state: draft.state,
            language: draft.language,
            text: draft.text,
            raw: draft.raw,
            ...(draft.reason ? { reason: draft.reason } : {}),
            ...(draft.note ? { note: draft.note } : {}),
          }
        : {}),
      waves,
    };
  }

  function prepareDraft(turn: TurnRef, request: DraftRequest, signal?: AbortSignal) {
    return ownerWork(
      turn,
      'prepare referral messages',
      async (client) => {
        const row = await onePerson(client, request.personId);
        if (row.draft_state === 'edited' && row.draft_edited_by !== 'nod' && !request.replace)
          throw failure(
            'The owner edited this message. Replace it only when the owner asks you to, then call draft_prepare again with replace: true.',
            409,
          );
        if (request.language !== undefined && request.language !== row.language)
          await client.query(
            'UPDATE job_people SET language=$3,revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2',
            [ownerId, row.id, request.language],
          );
        const made = await options.drafts.make(client, row.id, {
          replace: Boolean(request.replace),
          inputs: {
            ...(request.postingId ? { postingId: request.postingId } : {}),
            ...(request.programme ? { programme: request.programme } : {}),
            ...(request.track ? { track: request.track } : {}),
            ...(request.role ? { role: request.role } : {}),
          },
        });
        return draftResult(client, row.id, {
          saved: made.saved,
          missing: made.missing,
          ...(made.missing.includes('template')
            ? {
                next: 'The owner has no saved message template. Ask them to save one on the Jobs page, Templates tab.',
              }
            : made.missing.length
              ? {
                  next: `Nothing was saved. Ask the owner for ${made.missing.map((name) => `{${name}}`).join(', ')}, then call draft_prepare again with them.`,
                }
              : made.state === 'tailoring'
                ? {
                    next: "Nod's small model is tailoring it now, and the result reaches the owner on the Jobs page and on their chat channel. Change it in this chat only when the owner asks, following rules, with draft_save against draftRevision.",
                    rules: tailoringRules,
                  }
                : { rules: tailoringRules }),
        });
      },
      signal,
    );
  }

  async function markNoLuck(
    id: string,
    choice: boolean | null,
    revision?: number,
  ): Promise<JobNoLuckResult> {
    const sessionId = randomUUID();
    if (choice === true && !options.startChat)
      throw failure('New chats are unavailable on this server.', 503);
    let resume: string | null = null;
    let waiting = false;
    let closed = false;
    let start = await options.owned(async (client) => {
      const row = (
        await client.query<{
          id: string;
          status: JobNoLuckChoice;
          revision: number;
          apply_session_id: string | null;
          apply_by: 'owner' | 'rule' | null;
          apply_state: 'open' | 'starting' | 'lost' | null;
          chat_state: string | null;
          resuming: boolean;
        }>(
          `SELECT c.id,c.status,c.revision,c.apply_session_id,c.apply_by,${applyState} AS apply_state,
             (SELECT t.state FROM tasks t WHERE t.owner_id=c.owner_id AND t.id=c.apply_session_id) AS chat_state,
             COALESCE(c.apply_resume_at>now()-interval '2 minutes',false) AS resuming
           FROM job_companies c WHERE c.owner_id=$1 AND c.id=$2 FOR UPDATE`,
          [ownerId, parse(z.uuid(), id, 'The company id')],
        )
      ).rows[0];
      if (!row) throw failure('Company not found.', 404);
      if (choice !== true && revision !== row.revision)
        throw failure(
          'This company changed since you loaded it. Reload it, then make your choice again.',
          409,
        );
      const status: JobNoLuckChoice =
        choice === true ? 'no_luck' : choice === false ? 'keep_trying' : 'auto';
      if (row.status !== status)
        await client.query(
          `UPDATE job_companies SET status=$3,
             no_luck_at=CASE WHEN $3='no_luck' THEN now() END,no_luck_by=CASE WHEN $3='no_luck' THEN 'owner' END,
             revision=revision+1,updated_at=now()
           WHERE owner_id=$1 AND id=$2`,
          [ownerId, row.id, status],
        );
      if (
        choice === true &&
        options.continueChat &&
        row.apply_session_id &&
        row.apply_state === 'open' &&
        (row.apply_by === 'rule' || row.chat_state !== 'open') &&
        !row.resuming
      ) {
        if (await chatWaiting(client, ownerId, row.apply_session_id)) waiting = true;
        else {
          await client.query(
            'UPDATE job_companies SET apply_resume_at=now() WHERE owner_id=$1 AND id=$2',
            [ownerId, row.id],
          );
          resume = row.apply_session_id;
          closed = row.chat_state !== 'open';
        }
      }
      if (choice !== true || row.apply_state === 'open' || row.apply_state === 'starting')
        return null;
      await client.query(
        "UPDATE job_companies SET apply_session_id=$3,apply_started_at=now(),apply_by='owner' WHERE owner_id=$1 AND id=$2",
        [ownerId, row.id, sessionId],
      );
      return row.id;
    });
    let apply: JobNoLuckResult['apply'] =
      choice !== true ? null : waiting ? { state: 'needs_you' } : { state: 'reused' };
    const chat = resume as string | null;
    if (chat && options.continueChat) {
      let sent = false;
      try {
        const outcome = await options.continueChat(applyRequest(id), chat);
        sent = outcome === 'sent';
        if (outcome !== 'empty') apply = { state: sent ? 'resumed' : 'needs_you' };
        else if (closed) {
          const { rowCount } = await pool.query(
            `UPDATE job_companies SET apply_session_id=$4,apply_started_at=now(),apply_by='owner',apply_resume_at=NULL
             WHERE owner_id=$1 AND id=$2 AND apply_session_id=$3`,
            [ownerId, id, chat, sessionId],
          );
          if (rowCount) start = id;
        }
      } catch (error) {
        apply = { state: 'failed', error: error instanceof Error ? error.message : String(error) };
      }
      await pool.query(
        `UPDATE job_companies SET apply_resume_at=NULL,apply_by=CASE WHEN $4 THEN 'owner' ELSE apply_by END
         WHERE owner_id=$1 AND id=$2 AND apply_session_id=$3`,
        [ownerId, id, chat, sent],
      );
      options.changed();
    }
    if (start) {
      try {
        await options.startChat!(applyRequest(start), [], sessionId);
        apply = { state: 'started' };
      } catch (error) {
        await pool.query(
          `UPDATE job_companies SET apply_session_id=NULL,apply_started_at=NULL,apply_by=NULL
           WHERE owner_id=$1 AND id=$2 AND apply_session_id=$3`,
          [ownerId, start, sessionId],
        );
        apply = { state: 'failed', error: error instanceof Error ? error.message : String(error) };
      }
      options.changed();
    }
    return { company: await company(pool, id), apply };
  }

  async function startsToday(client: Query) {
    const { rows } = await client.query<{ today: number }>(
      "SELECT count(*)::int AS today FROM job_events WHERE owner_id=$1 AND kind='apply_started' AND created_at>=$2",
      [ownerId, localDayStart(await options.timeZone(), new Date())],
    );
    return {
      daily: (await options.settings(client)).applyLimits.daily,
      today: rows[0]?.today ?? 0,
    };
  }

  async function startAutomatic(client: PoolClient, start: StartWork) {
    const { daily, today } = await startsToday(client);
    let room = daily - today;
    if (room <= 0) return [];
    const due = (await summaries(client)).list
      .map((entry) => entry.company)
      .filter(
        (entry) =>
          entry.noLuck.choice === 'auto' &&
          entry.noLuck.by === 'rule' &&
          entry.openPostings > 0 &&
          (!entry.applyChat || entry.applyChat.state === 'lost'),
      )
      .sort(
        (a, b) =>
          Date.parse(a.noLuck.since ?? '') - Date.parse(b.noLuck.since ?? '') ||
          a.id.localeCompare(b.id),
      );
    const started: string[] = [];
    for (const entry of due) {
      if (room <= 0) break;
      const earlier = await client.query(
        "SELECT 1 FROM job_events WHERE owner_id=$1 AND source='apply-auto' AND source_ref=$2",
        [ownerId, entry.id],
      );
      if (earlier.rowCount) continue;
      const sessionId = randomUUID();
      await client.query(
        `UPDATE job_companies SET apply_session_id=$3,apply_started_at=now(),apply_by='rule'
         WHERE owner_id=$1 AND id=$2`,
        [ownerId, entry.id, sessionId],
      );
      await client.query(
        `INSERT INTO job_events(id,owner_id,kind,source,source_ref) VALUES($1,$2,'apply_started','apply-auto',$3)`,
        [randomUUID(), ownerId, entry.id],
      );
      await start(client, {
        sessionId,
        title: `Apply at ${companyLabel(entry.name)}`,
        brief: automaticApplyRequest(entry.id),
        sourceId: `job-apply:${sessionId}`,
      });
      started.push(entry.id);
      room--;
    }
    return started;
  }

  function updatePerson(
    id: string,
    { opening, ...next }: PersonChange,
    revision: number,
    how: { replaceEdits?: boolean; make?: boolean } = {},
  ): Promise<JobPerson> {
    return options.owned(async (client) => {
      const current = await onePerson(client, id);
      if (current.revision !== revision)
        throw failure(
          'This person changed since you loaded the company. Reload it, then make your change again.',
          409,
        );
      const changed = await change(
        client,
        current,
        {
          ...next,
          ...(opening
            ? { opening: await options.openings.chosen(client, current.company_id, opening) }
            : {}),
        },
        'The person',
        how.replaceEdits,
      );
      if (how.make && !changed.draft) await options.drafts.make(client, changed.id);
      return personView(await onePerson(client, id), await viewer(client));
    });
  }

  async function chooseOpening(
    client: Query,
    id: string,
    choice: JobOpeningChoice | null,
    newOnly = false,
  ) {
    const companyId = parse(z.uuid(), id, 'The company id');
    const chosen = choice && (await options.openings.chosen(client, companyId, choice));
    const { rows: companies } = await client.query<{ opening: unknown }>(
      'SELECT opening FROM job_companies WHERE owner_id=$1 AND id=$2 FOR UPDATE',
      [ownerId, companyId],
    );
    if (!companies[0]) throw failure('Company not found.', 404);
    await client.query(
      `UPDATE job_companies SET opening=$3,inviting_at=CASE WHEN $4 THEN now() ELSE inviting_at END
       WHERE owner_id=$1 AND id=$2`,
      [ownerId, companyId, chosen && JSON.stringify(chosen), Boolean(chosen)],
    );
    if (newOnly) return;
    const withdrawn = savedOpening(companies[0].opening);
    const next = await options.openings.forCompany(client, companyId);
    if (!next && !withdrawn) return;
    const { rows } = await client.query<PersonRow>(
      `SELECT * FROM job_people WHERE owner_id=$1 AND company_id=$2 AND status IN ('invited','accepted')
         AND opening->>'by' IS DISTINCT FROM 'owner' ORDER BY created_at,id FOR UPDATE`,
      [ownerId, companyId],
    );
    for (const row of rows) {
      const own = savedOpening(row.opening);
      if (next) await change(client, row, { opening: { ...next, by: 'guess' } }, 'The person');
      else if (own && withdrawn && openingName(own) === openingName(withdrawn))
        await change(client, row, { opening: null }, 'The person');
    }
  }

  async function removePeople(client: Query, ids: string[]) {
    await client.query(
      `INSERT INTO job_events(id,owner_id,kind,source,source_ref,created_at)
       SELECT gen_random_uuid(),owner_id,'deleted_invite','deleted-invite',id::text,invited_at FROM job_people
       WHERE owner_id=$1 AND id=ANY($2::uuid[]) AND invited_at>now()-interval '8 days' ON CONFLICT DO NOTHING`,
      [ownerId, ids],
    );
    await client.query(
      `DELETE FROM job_events WHERE owner_id=$1 AND source IN ('draft','accept','accept-missing')
         AND source_ref=ANY($2::text[])`,
      [ownerId, ids],
    );
    await client.query(
      'UPDATE job_events SET person_id=NULL WHERE owner_id=$1 AND person_id=ANY($2::uuid[])',
      [ownerId, ids],
    );
    await client.query('DELETE FROM job_people WHERE owner_id=$1 AND id=ANY($2::uuid[])', [
      ownerId,
      ids,
    ]);
  }

  async function removeCompany(client: Query, id: string) {
    const row = (
      await client.query<{ id: string; busy: boolean }>(
        `SELECT c.id,${applyOpen} AS busy FROM job_companies c WHERE c.owner_id=$1 AND c.id=$2 FOR UPDATE`,
        [ownerId, parse(z.uuid(), id, 'The company id')],
      )
    ).rows[0];
    if (!row) throw failure('Company not found.', 404);
    if (row.busy)
      throw failure(
        'The apply chat for this company is still open. Tell Nod there to stop, then delete the company.',
        409,
      );
    const ids = async (table: 'job_people' | 'job_postings') =>
      (
        await client.query<{ id: string }>(
          `SELECT id FROM ${table} WHERE owner_id=$1 AND company_id=$2 FOR UPDATE`,
          [ownerId, row.id],
        )
      ).rows.map((entry) => entry.id);
    await removePeople(client, await ids('job_people'));
    await options.removePostings(client, await ids('job_postings'));
    await client.query(
      'UPDATE job_events SET company_id=NULL WHERE owner_id=$1 AND company_id=$2',
      [ownerId, row.id],
    );
    await client.query('DELETE FROM job_companies WHERE owner_id=$1 AND id=$2', [ownerId, row.id]);
  }

  async function mergeCompanies(client: Query, id: string, from: string) {
    const ids = [
      parse(z.uuid(), id, 'The company id'),
      parse(z.uuid(), from, 'The other company id'),
    ];
    if (ids[0] === ids[1]) throw failure('Choose another company to merge with.');
    const { rows } = await client.query<{
      id: string;
      name: string;
      key: string;
      linkedin_slug: string | null;
      chat: number;
    }>(
      `SELECT c.id,c.name,c.key,c.linkedin_slug,CASE WHEN c.apply_session_id IS NULL THEN 0
         WHEN ${applyState}='starting' THEN 3 WHEN ${applyState}='lost' THEN 1
         ELSE (SELECT CASE WHEN t.state='open' THEN 3 ELSE 2 END FROM tasks t
           WHERE t.owner_id=c.owner_id AND t.id=c.apply_session_id) END AS chat
       FROM job_companies c WHERE c.owner_id=$1 AND c.id=ANY($2::uuid[]) ORDER BY c.id FOR UPDATE`,
      [ownerId, ids],
    );
    const keep = rows.find((row) => row.id === ids[0]);
    const drop = rows.find((row) => row.id === ids[1]);
    if (!keep || !drop) throw failure('Company not found.', 404);
    if (keep.chat === 3 && drop.chat === 3)
      throw failure(
        'Both companies have an open apply chat. Tell Nod in one of them to stop, then merge.',
        409,
      );
    if (drop.chat === 3)
      throw failure(
        `${drop.name} has an open apply chat, which only works while that company exists. Open ${drop.name} and merge ${keep.name} into it instead.`,
        409,
      );
    const move = (sql: string) => client.query(sql, [ownerId, keep.id, drop.id]);
    await move('UPDATE job_people SET company_id=$2 WHERE owner_id=$1 AND company_id=$3');
    await move('UPDATE job_postings SET company_id=$2 WHERE owner_id=$1 AND company_id=$3');
    await move('UPDATE job_events SET company_id=$2 WHERE owner_id=$1 AND company_id=$3');
    await move(
      `UPDATE job_events SET source_ref=$2::uuid::text WHERE owner_id=$1 AND source='apply-auto' AND source_ref=$3::uuid::text
         AND NOT EXISTS (SELECT 1 FROM job_events WHERE owner_id=$1 AND source='apply-auto' AND source_ref=$2::uuid::text)`,
    );
    await move('UPDATE job_company_aliases SET company_id=$2 WHERE owner_id=$1 AND company_id=$3');
    const chat = drop.chat > keep.chat ? 'd' : 'k';
    await move(`WITH d AS (DELETE FROM job_companies WHERE owner_id=$1 AND id=$3 RETURNING *)
      UPDATE job_companies k SET careers_url=COALESCE(k.careers_url,d.careers_url),
        status=CASE WHEN k.status='auto' THEN d.status ELSE k.status END,
        no_luck_at=CASE WHEN k.status='auto' THEN d.no_luck_at ELSE k.no_luck_at END,
        no_luck_by=CASE WHEN k.status='auto' THEN d.no_luck_by ELSE k.no_luck_by END,
        ${['apply_session_id', 'apply_started_at', 'apply_by', 'apply_resume_at']
          .map((column) => `${column}=${chat}.${column}`)
          .join(',')},
        apply_origins=ARRAY(SELECT DISTINCT unnest(k.apply_origins||d.apply_origins)),
        opening=COALESCE(k.opening,d.opening),inviting_at=GREATEST(k.inviting_at,d.inviting_at),
        outcome=CASE WHEN d.outcome_at>k.outcome_at OR k.outcome_at IS NULL THEN d.outcome ELSE k.outcome END,
        outcome_at=GREATEST(k.outcome_at,d.outcome_at),revision=k.revision+1,updated_at=now()
      FROM d WHERE k.owner_id=$1 AND k.id=$2`);
    if (drop.linkedin_slug && !keep.linkedin_slug)
      await client.query('UPDATE job_companies SET linkedin_slug=$3 WHERE owner_id=$1 AND id=$2', [
        ownerId,
        keep.id,
        drop.linkedin_slug,
      ]);
    const short = shortName(drop.name);
    const aliases = [
      { name: drop.name, key: drop.key },
      ...(short ? [short] : []),
      ...(drop.linkedin_slug ? [{ name: drop.name, key: slugKey(drop.linkedin_slug) }] : []),
    ];
    await client.query(
      'DELETE FROM job_company_apart WHERE owner_id=$1 AND company_id=$2 AND key=ANY($3::text[])',
      [ownerId, keep.id, aliases.map((alias) => alias.key)],
    );
    for (const alias of aliases) await addAlias(client, ownerId, keep.id, alias);
  }

  async function keepApart(client: Query, id: string, name: string) {
    const companyId = parse(z.uuid(), id, 'The company id');
    const { rows } = await client.query<{ key: string }>(
      'DELETE FROM job_company_aliases WHERE owner_id=$1 AND company_id=$2 AND name=$3 RETURNING key',
      [ownerId, companyId, name],
    );
    if (!rows.length) throw failure('This company has no such other name. Reload the page.', 404);
    const keys = rows.map((row) => row.key);
    await client.query(
      `INSERT INTO job_company_apart(owner_id,key,company_id) SELECT $1,unnest($3::text[]),$2 ON CONFLICT DO NOTHING`,
      [ownerId, companyId, keys],
    );
    await client.query(
      `UPDATE job_companies SET linkedin_slug=NULL WHERE owner_id=$1 AND id=$2 AND 'linkedin:'||linkedin_slug=ANY($3::text[])`,
      [ownerId, companyId, keys],
    );
  }

  async function seenPerson(client: Query, key: string, urn: string | null, label: string) {
    const { rows } = await client.query<PersonRow>(
      `SELECT * FROM job_people WHERE owner_id=$1
         AND (profile_key=$2 OR ($3::text IS NOT NULL AND (member_urn=$3 OR profile_key=$3)))
       ORDER BY created_at,id FOR UPDATE`,
      [ownerId, key, urn],
    );
    if (rows.length > 1)
      throw failure(
        `${label}: the profile ${key} and the member id ${urn} belong to different people in the job search, so Nod changed neither.`,
        409,
      );
    const person = rows[0];
    if (!person) return undefined;
    if (urn && person.member_urn && person.member_urn !== urn)
      throw failure(
        `${label}: ${person.profile_key} already has another member id, so Nod kept it.`,
        409,
      );
    if (!memberId.test(key) && !memberId.test(person.profile_key) && person.profile_key !== key)
      throw failure(
        `${label}: the member id ${urn} belongs to ${person.profile_key}, not ${key}, so Nod changed neither.`,
        409,
      );
    return person;
  }

  async function onLinkedIn(client: Query, page: LinkedInCompany) {
    const bySlug = page.slug
      ? (
          await client.query<{ id: string }>(
            `SELECT id FROM job_companies WHERE owner_id=$1 AND linkedin_slug=$2
             UNION ALL SELECT company_id FROM job_company_aliases WHERE owner_id=$1 AND key=$3 LIMIT 1`,
            [ownerId, page.slug, slugKey(page.slug)],
          )
        ).rows[0]
      : undefined;
    if (bySlug) return bySlug.id;
    if (!page.name || !keyOf(page.name)) return null;
    return (await companyNamed(client, ownerId, page.name, page.slug))?.id ?? null;
  }

  async function pageCompany(client: Query, page: LinkedInCompany) {
    const id = await onLinkedIn(client, page);
    if (!id) return null;
    const { postings: _postings, ...view } = await company(client, id);
    return view;
  }

  async function logInvites(
    client: Query,
    page: LinkedInCompany & { name: string },
    people: SeenPerson[],
  ) {
    const companyId =
      (await onLinkedIn(client, page)) ??
      (await ensureCompany(client, ownerId, page.name, page.slug));
    if (!companyId)
      throw failure(`"${page.name}" isn't a company name Nod can use, so the invite wasn't saved.`);
    if (page.slug)
      await client.query(
        `UPDATE job_companies SET linkedin_slug=$3 WHERE owner_id=$1 AND id=$2 AND linkedin_slug IS NULL
           AND NOT EXISTS (SELECT 1 FROM job_companies o WHERE o.owner_id=$1 AND o.linkedin_slug=$3)`,
        [ownerId, companyId, page.slug],
      );
    const name = clean(page.name, 160);
    const key = keyOf(name);
    const short = shortName(name);
    for (const alias of [...(key ? [{ name, key }] : []), ...(short ? [short] : [])])
      await addAlias(client, ownerId, companyId, alias);
    const saved = [];
    for (const [index, person] of people.entries()) {
      const profile = linkedInPerson(person.profileUrl);
      if (!profile) throw failure(`people.${index}: profileUrl isn't a LinkedIn profile link.`);
      const urn = person.memberUrn ?? profile.urn;
      const known = await seenPerson(client, profile.key, urn, `people.${index}`);
      const { created, row } = await savePerson(
        client,
        known
          ? {
              id: known.id,
              profileUrl: person.profileUrl,
              ...(urn ? { memberUrn: urn } : {}),
              ...(known.name ? {} : { name: person.name }),
              ...(known.headline ? {} : { headline: person.headline }),
            }
          : {
              profileUrl: person.profileUrl,
              ...(urn ? { memberUrn: urn } : {}),
              name: person.name,
              headline: person.headline,
              companyId,
              status: 'invited',
            },
        `people.${index}`,
      );
      saved.push({ id: row.id, created, status: row.status, companyId: row.company_id });
    }
    return { companyId, saved };
  }

  async function acceptedPeople(client: Query) {
    const { rows } = await client.query<PersonRow & { company_name: string }>(
      `SELECT p.*,c.name AS company_name FROM job_people p
       JOIN job_companies c ON c.owner_id=p.owner_id AND c.id=p.company_id
       WHERE p.owner_id=$1 AND p.status='accepted'
       ORDER BY p.accepted_at DESC NULLS LAST,p.id LIMIT 50`,
      [ownerId],
    );
    if (!rows.length) return { people: [], openings: {} };
    const show = await viewer(client);
    const waves = new Map(
      (await summaries(client)).list.map((entry) => [entry.company.id, entry.company.waves]),
    );
    const openings: Record<string, JobCompanyView['openings']> = {};
    for (const row of rows)
      openings[row.company_id] ??= await options.openings.choices(client, row.company_id);
    const people = rows.flatMap((row) => {
      const company = waves.get(row.company_id);
      return company
        ? [{ ...personView(row, show), company: row.company_name, waves: company }]
        : [];
    });
    return { people, openings };
  }

  async function profileTracked(client: Query, profileUrl: string, urn: string) {
    const profile = linkedInPerson(profileUrl);
    if (!profile || profile.urn)
      throw failure(
        'profileUrl needs the readable profile link, such as https://www.linkedin.com/in/example-name.',
      );
    return seenPerson(client, profile.key, urn, 'The profile');
  }

  async function pairProfile(client: Query, profileUrl: string, urn: string) {
    const known = await profileTracked(client, profileUrl, urn);
    if (!known) return null;
    const { row } = await savePerson(
      client,
      { id: known.id, profileUrl, memberUrn: urn },
      'The profile',
    );
    return row.id;
  }

  async function markAccepted(client: Query, profileUrls: string[], at?: string) {
    const keys = [
      ...new Set(
        profileUrls.flatMap((url) => {
          const profile = linkedInPerson(url);
          return profile ? [profile.key] : [];
        }),
      ),
    ];
    if (!keys.length) return [];
    const { rows } = await client.query<PersonRow>(
      `SELECT * FROM job_people WHERE owner_id=$1 AND status='invited'
         AND (profile_key=ANY($2::text[]) OR member_urn=ANY($2::text[]))
       ORDER BY created_at,id FOR UPDATE`,
      [ownerId, keys],
    );
    const accepted: string[] = [];
    for (const row of rows)
      accepted.push(
        (await change(client, row, { status: 'accepted', ...(at ? { at } : {}) }, 'The person')).id,
      );
    return accepted;
  }

  function handles(raw: unknown) {
    const action =
      raw && typeof raw === 'object' ? (raw as { action?: unknown }).action : undefined;
    return typeof action === 'string' && companyActions.has(action);
  }

  async function execute(turn: TurnRef, raw: unknown, signal?: AbortSignal) {
    const request = parse(toolInput, raw, 'The jobs request');
    const value = await (async (): Promise<unknown> => {
      switch (request.action) {
        case 'companies': {
          const view = await companies(pool, { ...request, limit: request.limit ?? 50 });
          return {
            ...view,
            companies: view.companies.map(toolCompany),
          };
        }
        case 'company': {
          const {
            people,
            postings,
            opening,
            openings: _,
            ...view
          } = await company(pool, request.id);
          return {
            ...toolCompany(view),
            opening: toolOpening(opening),
            people: people.map(toolPerson),
            postings: postings.map(toolPosting),
          };
        }
        case 'person_update':
          return updatePeople(turn, request.people, signal);
        case 'draft_prepare':
          return prepareDraft(turn, request, signal);
        case 'draft_save':
          return ownerWork(
            turn,
            'change referral messages',
            async (client) => {
              await options.drafts.save(client, request.personId, {
                text: request.text,
                ...(request.changes !== undefined ? { changes: request.changes } : {}),
                revision: request.revision,
                actor: 'nod',
                replace: Boolean(request.replace),
              });
              return draftResult(client, request.personId, { saved: true });
            },
            signal,
          );
      }
    })();
    if (request.action !== 'companies' && request.action !== 'company') options.changed();
    return untrustedBlock('job search records', JSON.stringify(value));
  }

  function registerRoutes(app: FastifyInstance) {
    app.get<{ Querystring: Record<string, string | undefined> }>(
      '/api/jobs/companies',
      async (request) => {
        const query = parse(
          z
            .object({
              filter: z.enum(jobCompanyFilters).optional(),
              search: z.string().trim().min(1).max(80).optional(),
              limit: z.coerce.number().int().min(1).max(mostListed).optional(),
            })
            .strict(),
          request.query,
          'The companies filter',
        );
        return companies(pool, query);
      },
    );
    app.get(
      '/api/jobs/companies/names',
      async (): Promise<JobCompanyName[]> =>
        (
          await pool.query<JobCompanyName>(
            'SELECT id,name FROM job_companies WHERE owner_id=$1 ORDER BY lower(name),id',
            [ownerId],
          )
        ).rows,
    );
    app.get<{ Params: { id: string } }>('/api/jobs/companies/:id', (request) =>
      company(pool, request.params.id),
    );
    app.put<{ Params: { id: string } }>(
      '/api/jobs/companies/:id/no-luck',
      async (request): Promise<JobNoLuckResult> => {
        const { noLuck, revision } = parse(
          z
            .object({ noLuck: z.boolean().nullable(), revision: z.int().min(0).optional() })
            .strict()
            .refine((value) => value.noLuck === true || value.revision !== undefined, {
              message: "Unticking or handing the choice back to Nod needs the company's revision.",
            }),
          request.body,
          'The no-luck choice',
        );
        return markNoLuck(request.params.id, noLuck, revision);
      },
    );
    app.put<{ Params: { id: string } }>('/api/jobs/companies/:id/opening', async (request) => {
      const { opening, newOnly } = parse(
        z.object({ opening: openingChoice.nullable(), newOnly: z.boolean().optional() }).strict(),
        request.body,
        'The position',
      );
      return options.owned(async (client) => {
        await chooseOpening(client, request.params.id, opening, newOnly);
        return company(client, request.params.id);
      });
    });
    app.post<{ Params: { id: string } }>('/api/jobs/companies/:id/merge', async (request) => {
      const { from } = parse(
        z.object({ from: z.uuid() }).strict(),
        request.body,
        'The company to merge',
      );
      return options.owned(async (client) => {
        await mergeCompanies(client, request.params.id, from);
        return company(client, request.params.id);
      });
    });
    app.post<{ Params: { id: string } }>('/api/jobs/companies/:id/apart', async (request) => {
      const { name } = parse(
        z.object({ name: z.string().min(1).max(1000) }).strict(),
        request.body,
        'The other name',
      );
      return options.owned(async (client) => {
        await keepApart(client, request.params.id, name);
        return company(client, request.params.id);
      });
    });
    app.post('/api/jobs/people', async (request) => {
      const input = parse(newPerson, request.body, 'The new person', (issue) =>
        issue.path[0] === 'profileUrl'
          ? 'Enter the link to their LinkedIn profile, such as https://www.linkedin.com/in/example-name.'
          : issue.path[0] === 'company' || issue.code === 'custom'
            ? 'Enter the company they work at.'
            : undefined,
      );
      return options.owned((client) => addPerson(client, input));
    });
    app.delete<{ Params: { id: string } }>('/api/jobs/companies/:id', async (request) => {
      await options.owned((client) => removeCompany(client, request.params.id));
      return { ok: true };
    });
    app.delete<{ Params: { id: string } }>('/api/jobs/people/:id', async (request) => {
      await options.owned(async (client) =>
        removePeople(client, [(await onePerson(client, request.params.id)).id]),
      );
      return { ok: true };
    });
    app.patch<{ Params: { id: string } }>('/api/jobs/people/:id', async (request) => {
      const { revision, ...next } = parse(
        z
          .object({
            ...personFields,
            opening: openingChoice.optional(),
            revision: z.int().min(0),
          })
          .strict()
          .refine(
            ({ revision: _, ...value }) => Object.values(value).some((v) => v !== undefined),
            {
              message: 'Send a status, name, headline, language or opening.',
            },
          ),
        request.body,
        'The person change',
      );
      return updatePerson(request.params.id, next, revision, { replaceEdits: true });
    });
    app.post<{ Params: { id: string } }>('/api/jobs/people/:id/draft', async (request) => {
      const { draftRevision, name, ...inputs } = parse(
        z
          .object({
            draftRevision: z.int().min(0),
            name: text(160).optional(),
            role: text(160).optional(),
            programme: text(160).optional(),
            track: text(160).optional(),
          })
          .strict(),
        request.body,
        'The remake',
      );
      return options.owned(async (client) => {
        const current = await onePerson(client, request.params.id);
        if (current.draft_revision !== draftRevision)
          throw failure(
            'This message changed since you opened it. Reload the company, then remake it again.',
            409,
          );
        if (name) await change(client, current, { name }, 'The person');
        const made = await options.drafts.make(client, current.id, {
          replace: true,
          completing: true,
          inputs,
        });
        return {
          person: personView(await onePerson(client, current.id), await viewer(client)),
          missing: made.missing,
        };
      });
    });
    app.put<{ Params: { id: string } }>('/api/jobs/people/:id/draft', async (request) => {
      const { text: body, draftRevision } = parse(
        z.object({ text: z.string().max(8000), draftRevision: z.int().min(0) }).strict(),
        request.body,
        'The message',
      );
      return options.owned(async (client) => {
        const current = await onePerson(client, request.params.id);
        await options.drafts.save(client, current.id, {
          text: body,
          revision: draftRevision,
          actor: 'owner',
        });
        return personView(await onePerson(client, current.id), await viewer(client));
      });
    });
  }

  return {
    handles,
    execute,
    registerRoutes,
    startAutomatic,
    startsToday,
    accept: async (client: Query, id: string, at: string) =>
      change(
        client,
        await onePerson(client, id),
        { status: 'accepted', at, fromAccept: true },
        'The person',
      ),
    helper: {
      find: onLinkedIn,
      company: pageCompany,
      invites: logInvites,
      accepted: acceptedPeople,
      languages: (client: Query) => options.drafts.languages(client),
      inviteCounts,
      updatePerson,
      chooseOpening,
      markNoLuck,
      profileTracked,
      pairProfile,
      markAccepted,
      askedAbout: async (client: Query, id: string) => {
        const about = (await options.openings.viewer(client))(
          (await onePerson(client, id)).opening,
        );
        return about && { name: about.name, url: about.url };
      },
      setStatus: async (client: Query, id: string, status: JobPersonStatus, at?: string) =>
        change(
          client,
          await onePerson(client, id),
          { status, ...(at ? { at } : {}) },
          'The person',
        ),
    },
  };
}

export type JobCompaniesHelper = ReturnType<typeof createJobCompanies>['helper'];
