import { programmeLine, type JobProfile } from '../shared/jobs.ts';
import { scanCountries, scanPlaces, scanTitles } from './job-scan-filters.ts';
import { jobUrlKey } from './job-urls.ts';

export type ScanPage = { url: string; company: string; enabled: boolean };

function bullets(items: string[], empty: string) {
  return items.length ? items.map((item) => `- ${item}`).join('\n') : empty;
}

function careerOpsProfile(profile: JobProfile) {
  const link = (pattern: RegExp) => profile.links.find((entry) => pattern.test(entry.label))?.url;
  const linkedin = link(/linkedin/i);
  const github = link(/github/i);
  const portfolio = profile.links.find((entry) => !/linkedin|github/i.test(entry.label))?.url;
  return {
    candidate: {
      full_name: profile.name,
      location: profile.location,
      ...(linkedin ? { linkedin } : {}),
      ...(github ? { github } : {}),
      ...(portfolio ? { portfolio_url: portfolio } : {}),
    },
    target_roles: {
      primary: profile.targetRoles,
      archetypes: profile.targetRoles.map((name) => ({ name, fit: 'primary' })),
    },
    narrative: { headline: profile.intro },
    location: { visa_status: profile.workAuthorization },
    language: { output: profile.languageRule.default },
  };
}

function profileNotes(profile: JobProfile) {
  return `# Job search profile

Nod writes this file from the owner's job profile. Change the profile in Nod; edits here are replaced.

## Introduction
${profile.intro || 'Not set.'}

## Target roles
${bullets(profile.targetRoles, 'Not set.')}

## Regions
${bullets(profile.regions, 'Not set.')}

## Location
${profile.location || 'Not set.'}

## Work authorization
${profile.workAuthorization || 'Not set.'}

## Languages
${bullets(profile.languages, 'Not set.')}

## Programmes and tracks
${bullets(profile.programmes.map(programmeLine), 'None.')}
`;
}

function experience(cv: string) {
  const dated =
    /\b(?:19|20)\d{2}\b|\b(?:present|expected|graduat\w*|student|intern(?:ship)?|years?)\b/i;
  return cv
    .split('\n')
    .map((line) =>
      line
        .replace(/[#*_`>|]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 160),
    )
    .filter((line) => dated.test(line))
    .slice(0, 12);
}

function brief(profile: JobProfile, cv: string) {
  return `# Triage brief

Nod writes this file from the owner's job profile for short checks. Full scoring also reads cv.md and modes/_profile.md.

## Identity
${[profile.name, profile.intro].filter(Boolean).join(': ') || 'Not set.'}
Location: ${profile.location || 'not set'}. Work authorization: ${profile.workAuthorization || 'not set'}.

## Target roles
${bullets(profile.targetRoles, 'Not set.')}

## Regions
${bullets(profile.regions, 'Any.')}

## Experience, from the CV
${bullets(experience(cv), 'Not set.')}

## Quick check
- A role that matches a target role in a listed region can pass.
- A role that needs work authorization the profile doesn't show, or clearly more years of experience than the CV shows, fails, however well its title fits. So does one for graduates only while the CV shows a student.
- Anything else is marginal: say why in one line.
`;
}

const defaultBoards = [
  { name: 'Remotive', provider: 'remotive' },
  { name: 'Himalayas', provider: 'himalayas' },
  { name: 'Jobicy', provider: 'jobicy' },
  { name: 'Remote OK', provider: 'remoteok' },
  { name: 'We Work Remotely', provider: 'weworkremotely' },
  { name: 'Working Nomads', provider: 'workingnomads' },
];

function trackedCompanies(portals: Record<string, unknown>, pages: ScanPage[]) {
  const own: unknown[] = Array.isArray(portals.tracked_companies) ? portals.tracked_companies : [];
  const known = new Set(
    own.map((entry) => {
      const address = (entry as { careers_url?: unknown } | null)?.careers_url;
      return typeof address === 'string' ? jobUrlKey(address) : null;
    }),
  );
  return [
    ...own,
    ...pages
      .filter((page) => page.enabled && !known.has(jobUrlKey(page.url)))
      .map((page) => ({
        name: page.company,
        careers_url: page.url,
        scan_method: 'websearch',
        scan_query: page.url,
      })),
  ];
}

export function hasRoles(profile: JobProfile, portals: Record<string, unknown>) {
  const own = (portals.title_filter as { positive?: unknown } | undefined)?.positive;
  return profile.targetRoles.length > 0 || (Array.isArray(own) && own.length > 0);
}

export function scanConfig(
  profile: JobProfile,
  portals: Record<string, unknown>,
  pages: ScanPage[] = [],
) {
  if (
    !profile.targetRoles.length &&
    !Object.keys(portals).length &&
    !pages.some((page) => page.enabled)
  )
    return undefined;
  return {
    title_filter: { positive: scanTitles(profile.targetRoles), negative: [] },
    ...(profile.regions.length
      ? {
          location_filter: {
            allow: scanPlaces(profile.regions, profile.location),
            remote_title_fallback: false,
          },
        }
      : {}),
    job_boards: defaultBoards,
    ...portals,
    ...(hasRoles(profile, portals) ? {} : { job_boards: [] }),
    tracked_companies: trackedCompanies(portals, pages),
    index: 'off',
  };
}

export function mapFilters(profile: JobProfile, portals: Record<string, unknown>) {
  const own = portals.title_filter as { positive?: unknown; negative?: unknown } | undefined;
  const words = (value: unknown) =>
    (Array.isArray(value) ? value : []).filter((entry) => typeof entry === 'string');
  return {
    titles: words(own?.positive).length ? words(own?.positive) : scanTitles(profile.targetRoles),
    unwanted: words(own?.negative),
    countries: scanCountries(profile.regions, profile.location),
  };
}

export function scanSummary(config: Record<string, unknown> | undefined) {
  const named = (value: unknown) =>
    (Array.isArray(value) ? value : []).filter(
      (entry): entry is { name: string; enabled?: unknown } =>
        Boolean(entry) && typeof entry === 'object' && typeof entry.name === 'string',
    );
  return {
    boards: named(config?.job_boards)
      .filter((entry) => entry.enabled !== false)
      .map((entry) => entry.name),
    companies: named(config?.tracked_companies).filter((entry) => entry.enabled !== false).length,
  };
}

export function careerOpsFiles(input: {
  profile: JobProfile;
  portals: Record<string, unknown>;
  pages?: ScanPage[];
  main?: { markdown: string } | undefined;
}) {
  const { profile, portals, pages, main } = input;
  const files: Record<string, string> = {
    'config/profile.yml': `${JSON.stringify(careerOpsProfile(profile), null, 2)}\n`,
    'modes/_profile.md': profileNotes(profile),
    'modes/_brief.md': brief(profile, main?.markdown ?? ''),
  };
  const skipped: Record<string, string> = {};
  if (main?.markdown) files['cv.md'] = `${main.markdown}\n`;
  else
    skipped['cv.md'] = main ? 'The main CV has no converted text yet.' : 'There is no main CV yet.';
  const scan = scanConfig(profile, portals, pages);
  if (scan) files['portals.yml'] = `${JSON.stringify(scan, null, 2)}\n`;
  else skipped['portals.yml'] = 'The profile has no target roles or scan sources yet.';
  return { files, skipped };
}
