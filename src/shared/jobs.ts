import { z } from 'zod';

export const jobPlaceholders = [
  'greeting',
  'first_name',
  'company',
  'programme',
  'track',
  'role',
  'my_name',
  'my_intro',
] as const;

export const cvMimeTypes = {
  'application/pdf': 'PDF',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'DOCX',
} as const;

export const jobNumbers = {
  'inviteLimits.daily': { label: 'Invites a day', min: 0, max: 100 },
  'inviteLimits.weekly': { label: 'Invites a week', min: 0, max: 500 },
  'noLuck.noAcceptDays': { label: 'No luck after days without an accept', min: 1, max: 90 },
  'noLuck.noReplyDays': { label: 'No luck after days without a reply', min: 1, max: 90 },
  followUpDays: { label: 'Follow up after days without a reply', min: 1, max: 30 },
  'waves.size': { label: 'People in a wave', min: 1, max: 50 },
  'waves.max': { label: 'People a company, at most', min: 1, max: 200 },
  'applyLimits.daily': { label: 'Apply chats Nod starts by itself a day', min: 0, max: 20 },
  'applyLimits.perCompany': { label: 'Applications a company, at most', min: 1, max: 10 },
} as const;
export type JobNumber = keyof typeof jobNumbers;
const count = (name: JobNumber) => z.int().min(jobNumbers[name].min).max(jobNumbers[name].max);
export const numberNeeded = (name: JobNumber) =>
  `a whole number from ${jobNumbers[name].min} to ${jobNumbers[name].max}`;

const text = (max: number) => z.string().trim().max(max);
const item = (max: number) => z.string().trim().min(1).max(max);
const applyLimits = z
  .object({ daily: count('applyLimits.daily'), perCompany: count('applyLimits.perCompany') })
  .strict();
export const defaultApplyLimits = { daily: 3, perCompany: 2 };
export const languageTag = z
  .string()
  .trim()
  .regex(/^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i, 'Use a language tag such as en or fr-CA.')
  .transform((tag) =>
    tag
      .toLowerCase()
      .split('-')
      .map((part, index) =>
        !index || !/^(?:[a-z]{2}|[a-z]{4})$/.test(part)
          ? part
          : part.length === 2
            ? part.toUpperCase()
            : part[0]!.toUpperCase() + part.slice(1),
      )
      .join('-'),
  );

const followUpDays = count('followUpDays');
export const jobProfileFields = {
  name: text(120),
  intro: text(600),
  location: text(200),
  targetRoles: z.array(item(120)).max(30),
  regions: z.array(item(120)).max(30),
  languages: z.array(item(60)).max(20),
  languageRule: z
    .object({
      default: languageTag,
      byCountry: z.record(
        z.string().regex(/^[A-Z]{2}$/, 'Use a two-letter country code such as CA.'),
        languageTag,
      ),
    })
    .strict(),
  programmes: z
    .array(
      z
        .object({
          name: item(160),
          company: item(160).optional(),
          tracks: z.array(item(160)).max(50),
        })
        .strict(),
    )
    .max(50),
  workAuthorization: text(400),
  links: z
    .array(z.object({ label: item(60), url: z.url({ protocol: /^https?$/ }).max(500) }).strict())
    .max(20),
  followUpDays: followUpDays.default(3),
  inviteLimits: z
    .object({ daily: count('inviteLimits.daily'), weekly: count('inviteLimits.weekly') })
    .strict(),
  noLuck: z
    .object({
      noAcceptDays: count('noLuck.noAcceptDays'),
      noReplyDays: count('noLuck.noReplyDays'),
    })
    .strict(),
  waves: z.object({ size: count('waves.size'), max: count('waves.max') }).strict(),
  applyLimits: applyLimits.default(defaultApplyLimits),
};

export const defaultJobProfile: JobProfile = {
  name: '',
  intro: '',
  location: '',
  targetRoles: [],
  regions: [],
  languages: [],
  languageRule: { default: 'en', byCountry: {} },
  programmes: [],
  workAuthorization: '',
  links: [],
  followUpDays: 3,
  inviteLimits: { daily: 15, weekly: 80 },
  noLuck: { noAcceptDays: 7, noReplyDays: 5 },
  waves: { size: 5, max: 10 },
  applyLimits: defaultApplyLimits,
};

export const jobProfileSchema = z.object(jobProfileFields).strict();
export type JobProfile = z.infer<typeof jobProfileSchema>;
export const jobProfilePatch = z
  .object({
    ...jobProfileFields,
    languageRule: jobProfileFields.languageRule.partial(),
    followUpDays,
    inviteLimits: jobProfileFields.inviteLimits.partial(),
    noLuck: jobProfileFields.noLuck.partial(),
    waves: jobProfileFields.waves.partial(),
    applyLimits: applyLimits.partial(),
  })
  .partial()
  .strict();
export type JobProfilePatch = z.infer<typeof jobProfilePatch>;

export function storedProfile(data: Record<string, unknown>) {
  const link = jobProfileFields.links.element;
  return Array.isArray(data.links)
    ? { ...data, links: data.links.filter((entry) => link.safeParse(entry).success) }
    : data;
}

const profileLabels: Record<string, string> = {
  name: 'Name in messages',
  intro: 'Introduction',
  location: 'Location',
  targetRoles: 'Target roles',
  regions: 'Regions',
  languages: 'Languages you speak',
  programmes: 'Programmes and tracks',
  workAuthorization: 'Work authorization',
  links: 'Links',
};

const tooLong = (issue: z.core.$ZodIssue, what: string, items = 'lines') =>
  issue.code === 'too_big'
    ? `${what} can have at most ${issue.maximum.toLocaleString('en')} ${issue.origin === 'array' ? items : 'characters'}.`
    : undefined;

export function profileProblem(issue: z.core.$ZodIssue, path = issue.path.map(String)) {
  const [field = '', at = '', part] = path;
  const number = path.join('.');
  if (Object.hasOwn(jobNumbers, number))
    return `${jobNumbers[number as JobNumber].label} needs ${numberNeeded(number as JobNumber)}.`;
  if (field === 'languageRule') {
    if (at !== 'byCountry') return 'Message language needs a language tag such as en or fr-CA.';
    if (part === undefined) return undefined;
    return issue.code === 'invalid_key'
      ? `Language by country: "${part}" isn't a two-letter country code such as CA.`
      : `Language by country: ${part} needs a language tag such as en or fr-CA.`;
  }
  const label = profileLabels[field];
  if (!label) return undefined;
  if (!at) return tooLong(issue, label);
  const place = Number(at) + 1;
  if (field === 'links')
    return part === 'url'
      ? `Link ${place} needs a full address such as https://example.com.`
      : (tooLong(issue, `The label of link ${place}`) ?? `Link ${place} needs a label.`);
  if (field === 'programmes')
    return part === 'tracks'
      ? tooLong(
          issue,
          path[3] === undefined ? `Programme ${place}` : `A track of programme ${place}`,
          'tracks',
        )
      : part === 'company'
        ? (tooLong(issue, `The company of programme ${place}`) ??
          `Programme ${place} needs a company after @, or no @.`)
        : (tooLong(issue, `The name of programme ${place}`) ?? `Programme ${place} needs a name.`);
  return tooLong(issue, `${label}, line ${place},`);
}

export const programmeLine = (entry: JobProfile['programmes'][number]) =>
  `${entry.name}${entry.company ? ` @ ${entry.company}` : ''}${entry.tracks.length ? `: ${entry.tracks.join(', ')}` : ''}`;

export const jobPortalsSchema = z.record(z.string().min(1).max(80), z.unknown());

export const jobTemplateSchema = z
  .object({
    language: languageTag,
    body: z.string().trim().min(1).max(4000),
    greetings: z.record(z.string().regex(/^[a-z_]{1,30}$/), item(80)),
  })
  .strict();
export type JobTemplate = z.infer<typeof jobTemplateSchema>;

export function templateProblem(issue: z.core.$ZodIssue, path = issue.path.map(String)) {
  const [at = '', field] = path;
  const place = `Template ${Number(at) + 1}`;
  if (field === 'language') return `${place} needs a language tag such as en or fr-CA.`;
  if (field === 'body')
    return (
      tooLong(issue, `The message of template ${Number(at) + 1}`) ?? `${place} needs a message.`
    );
  if (field === 'greetings') return tooLong(issue, `A greeting of template ${Number(at) + 1}`);
  return undefined;
}

export function unknownPlaceholders(body: string) {
  return [
    ...new Set(
      [...body.matchAll(/\{([^{}]*)\}/g)]
        .map((match) => match[1]!)
        .filter((name) => !(jobPlaceholders as readonly string[]).includes(name)),
    ),
  ];
}

export function brokenPlaceholders(body: string) {
  const rest = body.replace(/\{[^{}]*\}/g, '\n');
  return [
    ...new Set(
      [...rest.matchAll(/\{[^{}\n]{0,30}|[^{}\s]{0,30}\}/g)].map((match) => match[0].trim()),
    ),
  ];
}

export const jobLimitFields = ['inviteLimits', 'noLuck', 'waves', 'applyLimits'] as const;
export const jobApplyLimits = applyLimits;

export type JobCv = {
  id: string;
  label: string;
  isMain: boolean;
  status: 'converting' | 'ready';
  revision: number;
  markdown: string;
  file: { id: string; name: string; mimeType: string; url: string } | null;
  pdf: { id: string; name: string; url: string } | null;
  pdfFile: string;
  converting: boolean;
  createdAt: string;
  updatedAt: string;
};

export type JobRevision<T> = {
  id: string;
  revision: number;
  actor: 'owner' | 'nod';
  createdAt: string;
  data: T;
};

export const jobProfileNeeds = [
  'name',
  'intro',
  'targetRoles',
  'regions',
  'programmes',
  'tracks',
] as const;
export type JobProfileNeed = (typeof jobProfileNeeds)[number];

export function missingProfile(profile: JobProfile, templates: Array<Pick<JobTemplate, 'body'>>) {
  const used = (name: (typeof jobPlaceholders)[number]) =>
    templates.some((entry) => entry.body.includes(`{${name}}`));
  const missing: Record<JobProfileNeed, boolean> = {
    name: !profile.name,
    intro: used('my_intro') && !profile.intro,
    targetRoles: !profile.targetRoles.length,
    regions: !profile.regions.length,
    programmes: (used('programme') || used('track')) && !profile.programmes.length,
    tracks:
      used('track') &&
      profile.programmes.length > 0 &&
      !profile.programmes.some((entry) => entry.tracks.length),
  };
  return jobProfileNeeds.filter((need) => missing[need]);
}

export type JobSetup = {
  items: Array<
    | { key: 'cv' | 'templates' | 'mail'; done: boolean }
    | {
        key: 'profile';
        done: boolean;
        missing: JobProfileNeed[];
      }
    | { key: 'radar'; done: boolean; paused: boolean }
  >;
  mainCv: { id: string; label: string; status: JobCv['status'] } | null;
};

export type JobProfileView = {
  profile: JobProfile;
  portals: Record<string, unknown>;
  revision: number;
};

export type JobTemplatesView = {
  templates: Array<JobTemplate & { revision: number }>;
  examples: boolean;
  revision: number;
};
