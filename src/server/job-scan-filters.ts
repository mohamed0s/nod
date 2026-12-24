import { fold } from './job-urls.ts';

const areas: Array<[labels: string[], countries: string]> = [
  [['Middle East', 'MENA', 'EMEA'], 'AE BH CY EG IL IQ IR JO KW LB OM PS QA SA SY TR YE'],
  [['GCC', 'Gulf'], 'AE BH KW OM QA SA'],
  [['North Africa', 'MENA'], 'DZ EG LY MA SD TN'],
  [
    ['Africa', 'EMEA'],
    'AO BF BI BJ BW CD CF CG CI CM CV DJ DZ EG ER ET GA GH GM GN GQ GW KE KM LR LS LY MA MG ML MR MU MW MZ NA NE NG RW SC SD SL SN SO SS ST SZ TD TG TN TZ UG ZA ZM ZW',
  ],
  [
    ['Europe', 'EMEA'],
    'AD AL AM AT AZ BA BE BG BY CH CY CZ DE DK EE ES FI FR GB GE GR HR HU IE IS IT LI LT LU LV MC MD ME MK MT NL NO PL PT RO RS SE SI SK SM TR UA XK',
  ],
  [
    ['European Union', 'EU'],
    'AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK',
  ],
  [
    ['Asia', 'APAC', 'Asia-Pacific', 'Asia Pacific'],
    'AF BD BN BT CN HK ID IN JP KG KH KR KZ LA LK MM MN MO MV MY NP PH PK SG TH TJ TL TM TW UZ VN',
  ],
  [['APAC', 'Asia-Pacific', 'Asia Pacific', 'Oceania'], 'AU FJ NZ PG'],
  [
    ['Latin America', 'LATAM', 'Americas'],
    'AR BO BR CL CO CR CU DO EC GT HN MX NI PA PE PR PY SV UY VE',
  ],
  [['Caribbean', 'Americas'], 'BB BS CU DO HT JM PR TT'],
  [['North America', 'Americas'], 'CA MX US'],
];

const aliases: Record<string, string> = {
  uae: 'AE',
  uk: 'GB',
  britain: 'GB',
  england: 'GB',
  us: 'US',
  usa: 'US',
  america: 'US',
  turkey: 'TR',
  'czech republic': 'CZ',
  'ivory coast': 'CI',
  korea: 'KR',
};

const countryNames = new Intl.DisplayNames(['en'], { type: 'region' });
const countries = new Map([
  ...areas
    .flatMap(([, codes]) => codes.split(' '))
    .map((code) => [fold(countryNames.of(code) ?? code), code] as const),
  ...Object.entries(aliases),
]);

const openToAll = [
  'exact:Remote',
  'exact:Fully Remote',
  'exact:100% Remote',
  'Anywhere',
  'Worldwide',
  'Global',
];

const mainCities = (code: string) =>
  ((new Intl.Locale(`und-${code}`) as { getTimeZones?(): string[] }).getTimeZones?.() ?? [])
    .map((zone) => zone.split('/'))
    .flatMap((parts) => (parts.length === 2 ? parts[1]!.replaceAll('_', ' ') : []));

export function scanCountries(regions: string[], home = '') {
  return [
    ...new Set(
      [...regions, ...home.split(/[,/·|]/)].flatMap((place) => countries.get(fold(place)) ?? []),
    ),
  ];
}

export function scanPlaces(regions: string[], home = '') {
  const codes = scanCountries(regions, home);
  const wider = areas
    .filter(([, list]) => codes.some((code) => list.split(' ').includes(code)))
    .flatMap(([labels]) => labels);
  const own = codes.flatMap((code) => [countryNames.of(code) ?? code, ...mainCities(code)]);
  return [
    ...new Set([
      ...regions.filter((region) => fold(region) !== 'remote'),
      ...own,
      ...openToAll,
      ...wider,
    ]),
  ];
}

const jobWords = new Set(
  'administrator analyst architect assistant associate consultant coordinator developer director engineer executive expert head intern junior lead manager officer operator principal representative senior specialist staff technician trainee'.split(
    ' ',
  ),
);
const builders = ['engineer', 'developer'];

export function scanTitles(roles: string[]) {
  return [
    ...new Set(
      roles.flatMap((role) => {
        const words = role.split(/[\s/,()]+/).filter(Boolean);
        const work = words.filter((word) => !jobWords.has(word.toLowerCase()));
        const kind = words.filter((word) => jobWords.has(word.toLowerCase()));
        if (!work.length) return [role];
        const own = work.length > 1 || /\p{Ll}\p{Lu}|^[\p{Lu}\d+#.]{2,}$/u.test(work[0]!);
        if (own || !kind.length) return [role, work.join(' + ')];
        const kinds = builders.includes(kind.at(-1)!.toLowerCase()) ? builders : [kind.at(-1)!];
        return [role, ...kinds.map((name) => `${work[0]} + ${name}`)];
      }),
    ),
  ];
}

function titleWords(title: string) {
  return fold(title.replace(/^(?:word|stem|exact):/i, ''))
    .split(/\s+\+\s+|\s+/)
    .filter(Boolean);
}

export function mapSearches(titles: string[]) {
  const wanted = titles.map(titleWords).filter((words) => words.length);
  const widest = wanted.filter(
    (words, index) =>
      !wanted.some(
        (other, at) =>
          at !== index &&
          other.every((word) => words.includes(word)) &&
          (other.length < words.length || at < index),
      ),
  );
  return widest.map((words) =>
    words
      .map((word) => (word.length > 3 && /[\p{L}\p{N}]$/u.test(word) ? `${word}*` : word))
      .join(' '),
  );
}

export function titleFits(title: string, wanted: string[], unwanted: string[] = []) {
  const text = fold(title);
  const parts = new Set(text.split(/[^\p{L}\p{N}+#.]+/u));
  const holds = (words: string[]) =>
    words.length > 0 &&
    words.every((word) => (word.length > 3 ? text.includes(word) : parts.has(word)));
  return (
    wanted.some((entry) => holds(titleWords(entry))) &&
    !unwanted.some((entry) => holds(titleWords(entry)))
  );
}
