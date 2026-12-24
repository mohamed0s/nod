import { z } from 'zod';
import type { JobOpening, JobOpeningChoice, JobOpeningOption } from '../shared/job-companies.ts';
import type { JobPostingStatus } from '../shared/job-postings.ts';
import type { JobProfile } from '../shared/jobs.ts';
import { fold, jobUrl } from './job-urls.ts';
import { clean } from './jobs-parsers.ts';
import { failure, type Query } from './jobs-shared.ts';

export const jobOpeningTables = `
  ALTER TABLE job_people ADD COLUMN IF NOT EXISTS opening jsonb;
  ALTER TABLE job_companies ADD COLUMN IF NOT EXISTS opening jsonb;
  ALTER TABLE job_companies ADD COLUMN IF NOT EXISTS inviting_at timestamptz;
`;

const word = (value: string | null | undefined) =>
  clean(value ?? '', 160)
    .replace(/[{}]/g, '')
    .trim();
const name = z.string().max(1000).transform(word).pipe(z.string().min(1, 'needs a name'));
export const openingChoice = z.union([
  z.object({ postingId: z.uuid() }).strict(),
  z.object({ programme: name, track: name.optional() }).strict(),
  z.object({ position: name }).strict(),
]);

const stored = z.object({
  by: z.enum(['owner', 'guess']),
  postingId: z.uuid().optional(),
  title: z.string(),
  programme: z.string(),
  track: z.string(),
});
export type StoredOpening = z.infer<typeof stored>;
export type OpeningInputs = {
  postingId?: string;
  programme?: string;
  track?: string;
  role?: string;
};
type Named = Pick<StoredOpening, 'title' | 'programme' | 'track'>;
type Programme = JobProfile['programmes'][number];
type Posting = {
  id: string;
  title: string;
  programme: string;
  track: string;
  url: string;
  status: JobPostingStatus;
  closed: boolean;
  score: number | null;
  score_kind: 'short' | 'full' | null;
};

export const savedOpening = (value: unknown) => stored.safeParse(value).data ?? null;
export const openingName = ({ title, programme, track }: Named) =>
  title || [programme, track].filter(Boolean).join(', ');
export const openingWords = ({ title, programme, track }: Named) =>
  [title, programme, title ? '' : track].filter(Boolean);
export function namesOpening(text: string, opening: Named | null) {
  const names = opening ? [opening.title, opening.programme].filter(Boolean) : [];
  return !names.length || names.some((entry) => fold(text).includes(fold(entry)));
}
export const drops = (text: string, base: string, words: string[]) =>
  words.some((entry) => fold(base).includes(fold(entry)) && !fold(text).includes(fold(entry)));

const address =
  /\b(?!(?:asp|vb|ado|ml|socket)\.(?:net|io)\b)[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.(?:com|net|org|io|me|co|ly|app|dev|xyz|info|link|site|online|top|ru|cn)\b(?:\/\S*)?/giu;
const contact =
  /\[([^\]\n]*)\]\([^)\n]*\)|\b[a-z][a-z\d+.-]*:\/\/\S+|\bwww\.\S+|\b(?:tg|mailto|tel|sms|javascript|data):\S+|[\w.+-]+@[\w-]+\.[\w.-]+|(?<![\w@])@\w+|\+?\d(?:[\s().-]?\d){8,}/gi;
function fromPosting(value: string): string {
  const kept = word(
    value
      .replace(contact, ' $1 ')
      .replace(address, ' ')
      .replace(/[([][\s,;]*[)\]]|[<>`]/g, ' ')
      .replace(/\s+/g, ' '),
  );
  return kept === value ? kept : fromPosting(kept);
}

const columns =
  'j.id,j.title,j.programme,j.track,j.url,j.status,j.closed_at IS NOT NULL AS closed,j.score,j.score_kind';
const quickMost = 3.5;
const optionsShown = 40;
const worthAsking = ({ status, score }: Posting) =>
  (status === 'new' || status === 'shortlisted') && (score === null || score >= 3);

const ofPosting = (posting: Posting, by: StoredOpening['by']): StoredOpening => ({
  by,
  postingId: posting.id,
  title: fromPosting(posting.title),
  programme: fromPosting(posting.programme),
  track: fromPosting(posting.track),
});
const ofProgramme = (entry: Programme, by: StoredOpening['by'], track = ''): StoredOpening => ({
  by,
  title: '',
  programme: word(entry.name),
  track: track || (entry.tracks.length === 1 ? word(entry.tracks[0]) : ''),
});
const choiceOf = ({ postingId, title, programme, track }: StoredOpening): JobOpeningChoice =>
  postingId
    ? { postingId }
    : title
      ? { position: title }
      : { programme, ...(track ? { track } : {}) };

function trackOf({ all, here }: { all: Programme[]; here: Programme[] }, opening: Named) {
  if (opening.track) return opening.track;
  const programme = fold(opening.programme);
  const entry = [...here, ...all].find((known) => fold(known.name) === programme);
  const tracks = [
    ...new Set(
      (programme ? (entry?.tracks ?? []) : all.flatMap((known) => known.tracks)).map(word),
    ),
  ];
  if (tracks.length === 1) return tracks[0]!;
  const inTitle = programme
    ? []
    : tracks.filter((track) => ` ${fold(opening.title)} `.includes(` ${fold(track)} `));
  return inTitle.length === 1 ? inTitle[0]! : '';
}

export function createJobOpenings(options: {
  ownerId: string;
  profile: (client: Query) => Promise<JobProfile>;
  uses: (client: Query) => Promise<Set<string>>;
  companyId: (client: Query, name: string) => Promise<string | undefined>;
}) {
  const { ownerId } = options;
  const both = (uses: Set<string>) => uses.has('role') && uses.has('programme');

  async function programmes(client: Query, companyId: string) {
    const { programmes: all, targetRoles } = await options.profile(client);
    const here: Programme[] = [];
    for (const entry of all)
      if (entry.company && (await options.companyId(client, entry.company)) === companyId)
        here.push(entry);
    return {
      all,
      here,
      fitting: here.length ? here : all.filter((entry) => !entry.company),
      role: targetRoles.length === 1 ? word(targetRoles[0]) : '',
    };
  }

  async function postings(client: Query, companyId: string, uses: Set<string>) {
    const { rows } = await client.query<Posting>(
      `SELECT ${columns} FROM job_postings j
       WHERE j.owner_id=$1 AND j.company_id=$2 AND j.status<>'skipped' AND j.closed_at IS NULL
       ORDER BY j.status='applied',((NOT $3 OR j.programme<>'') AND (NOT $4 OR j.track<>'')) DESC,
         CASE WHEN j.score_kind='full' THEN j.score WHEN j.score>${quickMost} THEN ${quickMost} ELSE j.score END DESC NULLS LAST,
         j.score DESC NULLS LAST,j.first_seen_at DESC,j.id`,
      [ownerId, companyId, both(uses), both(uses) && uses.has('track')],
    );
    return rows;
  }

  async function known(client: Query, companyId: string, id: string) {
    const { rows } = await client.query<Posting>(
      `SELECT ${columns} FROM job_postings j WHERE j.owner_id=$1 AND j.company_id=$2 AND j.id=$3`,
      [ownerId, companyId, id],
    );
    return rows[0];
  }

  async function named(client: Query, companyId: string, id: string) {
    const posting = await known(client, companyId, id);
    if (!posting) throw failure("That posting isn't one of this person's company's postings.", 404);
    if (posting.closed)
      throw failure(
        "That job is closed: it's no longer in the company's hiring system. Choose another one.",
        409,
      );
    if (posting.status === 'skipped') {
      await client.query(
        "UPDATE job_postings SET status='shortlisted',revision=revision+1,updated_at=now() WHERE owner_id=$1 AND id=$2",
        [ownerId, id],
      );
      await client.query('UPDATE job_companies SET inviting_at=now() WHERE owner_id=$1 AND id=$2', [
        ownerId,
        companyId,
      ]);
    }
    return ofPosting(posting, 'owner');
  }

  async function guess(client: Query, companyId: string): Promise<StoredOpening | null> {
    const { here, fitting, role } = await programmes(client, companyId);
    if (here.length) return here.length === 1 ? ofProgramme(here[0]!, 'guess') : null;
    const best = (await postings(client, companyId, await options.uses(client))).find(worthAsking);
    if (best) return ofPosting(best, 'guess');
    if (fitting.length === 1) return ofProgramme(fitting[0]!, 'guess');
    return role ? { by: 'guess', title: role, programme: '', track: '' } : null;
  }

  async function usable(client: Query, companyId: string, value: unknown) {
    const opening = savedOpening(value);
    if (!opening) return null;
    if (!opening.postingId) {
      if (opening.by === 'owner') return opening;
      const { here, role } = await programmes(client, companyId);
      if (opening.title) return opening.title === role ? null : opening;
      const entry = here.find((known) => fold(known.name) === fold(opening.programme));
      const track =
        entry?.tracks.find((known) => fold(known) === fold(opening.track)) ??
        (entry?.tracks.length === 1 ? '' : opening.track);
      return entry ? ofProgramme(entry, 'guess', word(track)) : null;
    }
    const posting = await known(client, companyId, opening.postingId);
    if (!posting || posting.closed) return null;
    const fits = opening.by === 'owner' ? posting.status !== 'skipped' : worthAsking(posting);
    return fits ? opening : null;
  }

  async function forCompany(client: Query, companyId: string) {
    const { rows } = await client.query<{ opening: unknown }>(
      'SELECT opening FROM job_companies WHERE owner_id=$1 AND id=$2',
      [ownerId, companyId],
    );
    return (await usable(client, companyId, rows[0]?.opening)) ?? (await guess(client, companyId));
  }

  async function forPerson(client: Query, person: { company_id: string; opening: unknown }) {
    const own = await usable(client, person.company_id, person.opening);
    if (own) return own;
    const next = await forCompany(client, person.company_id);
    return next && savedOpening(person.opening)?.by === 'guess'
      ? { ...next, by: 'guess' as const }
      : next;
  }

  async function chosen(
    client: Query,
    companyId: string,
    choice: JobOpeningChoice,
  ): Promise<StoredOpening> {
    if ('postingId' in choice) return named(client, companyId, choice.postingId);
    if ('position' in choice)
      return { by: 'owner', title: choice.position, programme: '', track: '' };
    const saved = (await programmes(client, companyId)).all.find(
      (entry) => fold(entry.name) === fold(choice.programme),
    );
    return ofProgramme(
      { name: choice.programme, tracks: saved?.tracks ?? [] },
      'owner',
      choice.track,
    );
  }

  async function typed(
    client: Query,
    person: { company_id: string; opening: unknown },
    inputs: OpeningInputs,
    completing = false,
  ): Promise<StoredOpening> {
    const role = word(inputs.role);
    const programme = word(inputs.programme);
    const saved =
      both(await options.uses(client)) || !(role || programme)
        ? await forPerson(client, person)
        : null;
    const kept = completing || saved?.by === 'owner' || !(role || programme) ? saved : null;
    const before = inputs.postingId
      ? await named(client, person.company_id, inputs.postingId)
      : kept;
    const moved = programme && before?.programme && fold(before.programme) !== fold(programme);
    const track = word(inputs.track);
    const corrected = track && before?.track && fold(before.track) !== fold(track);
    return {
      by: role || programme || inputs.postingId || corrected ? 'owner' : (before?.by ?? 'owner'),
      ...(before?.postingId && (inputs.postingId || !role) ? { postingId: before.postingId } : {}),
      title: role || (before?.title ?? ''),
      programme: programme || (before?.programme ?? ''),
      track: track || (moved ? '' : (before?.track ?? '')),
    };
  }

  async function values(
    client: Query,
    companyId: string,
    opening: StoredOpening | null,
    uses: Set<string>,
  ) {
    const offered = await programmes(client, companyId);
    const { title, programme: own, track } = opening ?? { title: '', programme: '', track: '' };
    const only = offered.fitting.length === 1 ? word(offered.fitting[0]!.name) : '';
    const programme = own || (both(uses) ? only : '');
    return {
      role: title || (both(uses) ? offered.role : uses.has('programme') ? '' : own),
      programme: programme || (both(uses) ? '' : title),
      track: trackOf(offered, { title, programme, track }),
    };
  }

  async function viewer(client: Query, companyId?: string) {
    const { rows } = await client.query<Posting>(
      `SELECT ${columns} FROM job_postings j WHERE j.owner_id=$1 AND (j.company_id=$2
         OR j.id::text IN (SELECT opening->>'postingId' FROM job_people WHERE owner_id=$1))`,
      [ownerId, companyId ?? null],
    );
    const linked = new Map(rows.map((row) => [row.id, row]));
    return (value: unknown): JobOpening | null => {
      const opening = savedOpening(value);
      if (!opening || !openingName(opening)) return null;
      const posting = opening.postingId ? linked.get(opening.postingId) : undefined;
      return {
        by: opening.by,
        name: openingName(opening),
        choice: choiceOf(opening),
        url: posting ? jobUrl(posting.url) : null,
        closed:
          Boolean(opening.postingId) &&
          (!posting || posting.closed || posting.status === 'skipped'),
        score: posting?.score ?? null,
        quick: posting?.score_kind === 'short',
      };
    };
  }

  async function choices(client: Query, companyId: string): Promise<JobOpeningOption[]> {
    const { fitting } = await programmes(client, companyId);
    const option = (opening: StoredOpening, posting?: Posting): JobOpeningOption => ({
      choice: choiceOf(opening),
      name: openingName(opening),
      score: posting?.score ?? null,
      quick: posting?.score_kind === 'short',
    });
    return [
      ...fitting.flatMap((entry) =>
        (entry.tracks.length ? entry.tracks : ['']).map((track) =>
          option(ofProgramme(entry, 'owner', word(track))),
        ),
      ),
      ...(await postings(client, companyId, new Set()))
        .slice(0, optionsShown)
        .map((posting) => option(ofPosting(posting, 'owner'), posting)),
    ];
  }

  async function adopt(client: Query) {
    const { rows } = await client.query<{
      id: string;
      company_id: string;
      draft: string;
      inputs: OpeningInputs | null;
    }>(
      `SELECT p.id,p.company_id,p.draft,to_jsonb(p)->'draft_inputs' AS inputs FROM job_people p
       WHERE p.owner_id=$1 AND p.opening IS NULL AND p.status IN ('invited','accepted')`,
      [ownerId],
    );
    for (const row of rows) {
      const { postingId, ...given } = row.inputs ?? {};
      const posting = postingId ? await known(client, row.company_id, postingId) : undefined;
      const open = posting && !posting.closed && posting.status !== 'skipped';
      if (open || Object.values(given).some(Boolean)) {
        const opening = await typed(
          client,
          { company_id: row.company_id, opening: null },
          { ...given, ...(open ? { postingId } : {}) },
        );
        await client.query('UPDATE job_people SET opening=$3 WHERE owner_id=$1 AND id=$2', [
          ownerId,
          row.id,
          JSON.stringify(opening),
        ]);
        continue;
      }
      const best = await forCompany(client, row.company_id);
      const { fitting } = await programmes(client, row.company_id);
      const others = row.draft
        ? [
            ...fitting.map((entry) => ofProgramme(entry, 'guess')),
            ...(await postings(client, row.company_id, new Set())).map((posting) =>
              ofPosting(posting, 'guess'),
            ),
          ].sort((a, b) => openingName(b).length - openingName(a).length)
        : [];
      const opening = [best, ...others].find(
        (entry) => entry && (!row.draft || namesOpening(row.draft, entry)),
      );
      if (opening)
        await client.query('UPDATE job_people SET opening=$3 WHERE owner_id=$1 AND id=$2', [
          ownerId,
          row.id,
          JSON.stringify(opening),
        ]);
    }
  }

  return { forCompany, forPerson, chosen, typed, values, viewer, choices, adopt };
}

export type JobOpenings = ReturnType<typeof createJobOpenings>;
