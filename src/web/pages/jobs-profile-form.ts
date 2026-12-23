import { programmeLine, type JobNumber, type JobProfile } from '../../shared/jobs';

export type ProfileForm = Record<
  | 'name'
  | 'intro'
  | 'location'
  | 'targetRoles'
  | 'regions'
  | 'languages'
  | 'languageDefault'
  | 'byCountry'
  | 'programmes'
  | 'workAuthorization'
  | 'links'
  | JobNumber,
  string
>;

const lines = (value: string) =>
  value
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);

const number = (value: string) => (value.trim() ? Number(value) : Number.NaN);

function split(line: string, separator: RegExp): [string, string] {
  const match = separator.exec(line);
  return match
    ? [line.slice(0, match.index).trim(), line.slice(match.index + match[0].length).trim()]
    : [line, ''];
}

function link(line: string) {
  const match = /^(?:(.*?)\s*:\s*)?([a-z][a-z\d+.-]*:\/\/\S+)$/i.exec(line);
  if (!match) {
    const [label, url] = split(line, /:\s*/);
    return { label, url };
  }
  const url = match[2]!;
  return { label: match[1]?.trim() || (URL.parse(url)?.hostname.replace(/^www\./, '') ?? ''), url };
}

export function toForm(profile: JobProfile): ProfileForm {
  return {
    name: profile.name,
    intro: profile.intro,
    location: profile.location,
    targetRoles: profile.targetRoles.join('\n'),
    regions: profile.regions.join('\n'),
    languages: profile.languages.join('\n'),
    languageDefault: profile.languageRule.default,
    byCountry: Object.entries(profile.languageRule.byCountry)
      .map(([country, language]) => `${country} = ${language}`)
      .join('\n'),
    programmes: profile.programmes.map(programmeLine).join('\n'),
    workAuthorization: profile.workAuthorization,
    links: profile.links.map((entry) => `${entry.label}: ${entry.url}`).join('\n'),
    'inviteLimits.daily': String(profile.inviteLimits.daily),
    'inviteLimits.weekly': String(profile.inviteLimits.weekly),
    'noLuck.noAcceptDays': String(profile.noLuck.noAcceptDays),
    'noLuck.noReplyDays': String(profile.noLuck.noReplyDays),
    followUpDays: String(profile.followUpDays),
    'waves.size': String(profile.waves.size),
    'waves.max': String(profile.waves.max),
    'applyLimits.daily': String(profile.applyLimits.daily),
    'applyLimits.perCompany': String(profile.applyLimits.perCompany),
  };
}

export function fromForm(form: ProfileForm): JobProfile {
  return {
    name: form.name.trim(),
    intro: form.intro.trim(),
    location: form.location.trim(),
    targetRoles: lines(form.targetRoles),
    regions: lines(form.regions),
    languages: lines(form.languages),
    languageRule: {
      default: form.languageDefault.trim() || 'en',
      byCountry: Object.fromEntries(
        lines(form.byCountry).map((line) => {
          const [country, language] = split(line, /\s*[=:]\s*/);
          return [country.toUpperCase(), language];
        }),
      ),
    },
    programmes: lines(form.programmes).map((line) => {
      const [programme, tracks] = split(line, /:\s*/);
      const [name, company] = split(programme, /\s+@\s*/);
      return {
        name,
        ...(company ? { company } : {}),
        tracks: tracks
          .split(',')
          .map((track) => track.trim())
          .filter(Boolean),
      };
    }),
    workAuthorization: form.workAuthorization.trim(),
    links: lines(form.links).map(link),
    inviteLimits: {
      daily: number(form['inviteLimits.daily']),
      weekly: number(form['inviteLimits.weekly']),
    },
    noLuck: {
      noAcceptDays: number(form['noLuck.noAcceptDays']),
      noReplyDays: number(form['noLuck.noReplyDays']),
    },
    followUpDays: number(form.followUpDays),
    waves: { size: number(form['waves.size']), max: number(form['waves.max']) },
    applyLimits: {
      daily: number(form['applyLimits.daily']),
      perCompany: number(form['applyLimits.perCompany']),
    },
  };
}
