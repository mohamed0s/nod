import { AsyncLocalStorage } from 'node:async_hooks';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import type { RuntimeContext, SkillLibrary } from '../ports/agent.ts';
import type { ConnectedApp } from '../ports/integrations.ts';
import {
  basicGuides,
  botLimitSize,
  botMemories,
  guideTools,
  type BotChoices,
  type BotLimits,
  type BotMemory,
} from '../shared/bot-limits.ts';
import { skillTitle } from '../shared/memory.ts';
import type { ApprovalPresentation } from './approvals.ts';
import { privateBots, readableBy } from './bot-memory.ts';
import { isChromeAction } from './chrome-browser.ts';
import { plainMarkdown } from './communication.ts';
import { isComputerAction } from './computer-use.ts';
import { isLocalFilesAction } from './local-files.ts';
import { workOriginSql } from './turn-chain.ts';

type App = Pick<ConnectedApp, 'slug' | 'name' | 'connectionId' | 'accountName' | 'accountEmail'>;
type Found = { slug?: string; connectionId?: string };
type Skill = { name: string };
type Connections = [
  action: 'list' | 'discover' | 'connect' | 'propose',
  service?: string,
  turn?: { turnId: string },
  proposal?: unknown,
  newAccount?: boolean,
  query?: string,
  connectionId?: string,
];

const listed = z
  .array(z.string().trim().min(1).max(200))
  .max(botLimitSize)
  .transform((values) => [...new Set(values)])
  .nullable()
  .optional();
export const botLimitFields = {
  apps: listed,
  skills: listed,
  memory: z.enum(botMemories).optional(),
};
export const botLimitColumns =
  'b.app_limit AS apps,b.skill_limit AS skills,b.memory_mode AS memory';
type Saved = { name: string; apps: string[] | null; skills: string[] | null; memory: BotMemory };

const readMail = 'GMAIL_FETCH_EMAILS';
const mailActions = new Set<unknown>(['match_mail', 'mail_status', 'mail_setup', 'offer_made']);

const memoryNames: Record<BotMemory, string> = {
  shared: 'shared with Nod and every bot',
  private: 'only this bot reads its notes, and it still reads the shared ones',
  separate: 'only this bot reads its notes, and it reads no others',
};

export async function saveBotLimits(
  client: Pick<PoolClient, 'query'>,
  ownerId: string,
  id: string,
  change: BotLimits,
) {
  if ([change.apps, change.skills, change.memory].every((value) => value === undefined)) return;
  await client.query(
    `UPDATE bots SET app_limit=CASE WHEN $3 THEN $4::text[] ELSE app_limit END,
       skill_limit=CASE WHEN $5 THEN $6::text[] ELSE skill_limit END,
       memory_mode=COALESCE($7,memory_mode),updated_at=now()
     WHERE id=$1 AND owner_id=$2`,
    [
      id,
      ownerId,
      change.apps !== undefined,
      change.apps ?? null,
      change.skills !== undefined,
      change.skills ?? null,
      change.memory ?? null,
    ],
  );
}

const permits = (allowed: string[], { slug, connectionId }: Found) =>
  (slug !== undefined && allowed.includes(slug)) ||
  (connectionId !== undefined && allowed.includes(connectionId));

const serviceOf = (slugs: string[], action: string) =>
  slugs
    .toSorted((left, right) => right.length - left.length)
    .find((slug) => action.startsWith(`${slug.toUpperCase()}_`));

const refused = (message: string) =>
  Object.assign(new Error(message), { statusCode: 403, notRun: true });

export function createBotLimits(options: {
  pool: Pool;
  ownerId: string;
  apps: () => Promise<App[]>;
  library: SkillLibrary;
  learned: () => Promise<Skill[]>;
}) {
  const { pool, ownerId, library } = options;
  const acting = new AsyncLocalStorage<{ turnId: string; listing: boolean }>();
  const alwaysOn = new Set([...(library.core ?? []), ...basicGuides]);

  async function scope(turnId: string) {
    return (
      await pool.query<Saved>(
        `SELECT b.name,${botLimitColumns} FROM bots b JOIN turns cur ON cur.id=$1 AND cur.owner_id=b.owner_id ${workOriginSql('cur')}
         WHERE b.owner_id=$2 AND (b.app_limit IS NOT NULL OR b.skill_limit IS NOT NULL)
           AND (b.id=cur.bot_id OR (cur.bot_id IS NULL AND b.archived_at IS NULL
             AND b.id::text=to_jsonb(work_schedule)->>'guide_bot_id'))`,
        [turnId, ownerId],
      )
    ).rows[0];
  }

  async function choices(): Promise<BotChoices> {
    const apps = new Map<string, BotChoices['apps'][number]>();
    const [connected, learned] = await Promise.all([options.apps(), options.learned()]);
    for (const app of connected) {
      const entry = apps.get(app.slug) ?? { slug: app.slug, name: app.name, accounts: [] };
      if (app.connectionId)
        entry.accounts.push({
          id: app.connectionId,
          label: app.accountName || app.accountEmail || app.name,
        });
      apps.set(app.slug, entry);
    }
    const listed =
      (own: boolean) =>
      ({ name }: Skill) => ({ name, title: skillTitle(name), own });
    return {
      apps: [...apps.values()],
      skills: [
        ...learned.map(listed(true)),
        ...library.catalog.filter(({ name }) => !alwaysOn.has(name)).map(listed(false)),
      ],
    };
  }

  function appNames(allowed: string[] | null, connected: App[]) {
    if (!allowed) return 'all connected apps';
    return (
      allowed
        .map((value) => {
          const account = connected.find((app) => app.connectionId === value);
          if (account)
            return `${account.name} (${account.accountName || account.accountEmail || 'one account'})`;
          const app = connected.find((item) => item.slug === value);
          return (
            app?.name ?? (z.uuid().safeParse(value).success ? 'a disconnected account' : value)
          );
        })
        .join(', ') || 'no connected apps'
    );
  }

  const skillNames = (allowed: string[] | null) =>
    allowed ? allowed.join(', ') || 'none' : 'all skills';

  async function check(change: BotLimits, id?: string) {
    if (!change.apps && !change.skills) return;
    const [known, current] = await Promise.all([choices(), id ? currentOf(id) : undefined]);
    const lists = {
      apps: known.apps.flatMap((app) => [app.slug, ...app.accounts.map((item) => item.id)]),
      skills: [...known.skills.map(({ name }) => name), ...alwaysOn],
    };
    for (const kind of ['apps', 'skills'] as const) {
      const unknown = (change[kind] ?? []).filter(
        (value) => !lists[kind].includes(value) && !current?.[kind]?.includes(value),
      );
      if (unknown.length)
        throw Object.assign(
          new Error(
            `${kind === 'apps' ? 'Not a connected app or account' : 'Not a skill or guide'}: ${unknown.join(', ')}. Choose from: ${(kind === 'apps' ? known.apps.map(({ slug }) => slug) : lists.skills).join(', ') || 'none'}.`,
          ),
          { statusCode: 400, notRun: true },
        );
    }
  }

  async function currentOf(id: string) {
    return (
      await pool.query<Saved>(
        `SELECT b.name,${botLimitColumns} FROM bots b WHERE b.id=$1 AND b.owner_id=$2`,
        [id, ownerId],
      )
    ).rows[0];
  }

  async function review(
    { id, apps, skills, memory, ...rest }: BotLimits & { id?: string } & Record<string, unknown>,
    create = false,
  ): Promise<{ check: Record<string, unknown>; presentation?: ApprovalPresentation } | undefined> {
    if ([apps, skills, memory].every((value) => value === undefined)) return undefined;
    if (!create && Object.values(rest).some((value) => value !== undefined))
      throw Object.assign(
        new Error(
          'Change apps, skills or memory in an update of their own, so the owner sees exactly that change.',
        ),
        { statusCode: 400, notRun: true },
      );
    await check({ apps, skills }, id);
    const [connected, current] = await Promise.all([
      options.apps(),
      id ? currentOf(id) : undefined,
    ]);
    const lines = [
      ...(apps === undefined
        ? []
        : [
            {
              label: 'Apps',
              after: appNames(apps, connected),
              now: appNames(current?.apps ?? null, connected),
            },
          ]),
      ...(skills === undefined
        ? []
        : [
            {
              label: 'Skills',
              after: skillNames(skills),
              now: skillNames(current?.skills ?? null),
            },
          ]),
      ...(memory === undefined
        ? []
        : [
            {
              label: 'Memory',
              after: memoryNames[memory],
              now: memoryNames[current?.memory ?? 'shared'],
            },
          ]),
    ];
    return {
      check: {
        limits: Object.fromEntries(
          lines.map(({ label, after, now }) => [
            label.toLowerCase(),
            create ? { set: after } : { set: after, now },
          ]),
        ),
      },
      ...(create
        ? {}
        : {
            presentation: {
              question: [
                `Change these settings of **${plainMarkdown(current?.name ?? 'this bot')}**?`,
                ...lines.map(
                  ({ label, after, now }) =>
                    `${label}: ${plainMarkdown(after)}. Now: ${plainMarkdown(now)}.`,
                ),
              ].join('\n'),
              action: 'Change',
              decline: 'Cancel',
            },
          }),
    };
  }

  async function assertApp(turnId: string, action: string, args: Record<string, unknown>) {
    if (isLocalFilesAction(action) || isComputerAction(action) || isChromeAction(action)) return;
    const bot = await scope(turnId);
    const allowed = bot?.apps;
    if (!bot || !allowed) return;
    const connected = await options.apps();
    const connectionId = typeof args.connectionId === 'string' ? args.connectionId : undefined;
    const searching = action === 'SEARCH_TOOLS';
    if (searching && !connectionId) return;
    const account = connectionId
      ? connected.find((app) => app.connectionId === connectionId)
      : undefined;
    const named = !searching && !action.startsWith('CONNECTED_');
    const slug = named
      ? serviceOf([...connected.map((app) => app.slug), ...allowed], action)
      : account?.slug;
    const accounts = connected.filter((app) => app.slug === slug);
    if (
      connectionId
        ? (!account || account.slug === slug) && permits(allowed, { slug, connectionId })
        : (slug !== undefined && allowed.includes(slug)) ||
          (accounts.length > 0 && accounts.every((app) => permits(allowed, app)))
    )
      return;
    const usable = accounts.filter((app) => permits(allowed, app));
    throw refused(
      usable.length
        ? `The owner limited ${bot.name} to some ${accounts[0]!.name} accounts. Use connectionId ${usable.map((app) => app.connectionId).join(' or ')}. Nothing was sent.`
        : `The owner limited ${bot.name} to ${appNames(allowed, connected)}. ${accounts[0]?.name ?? account?.name ?? action} is not included, so nothing was sent. Only the owner can change that, in this bot's settings.`,
    );
  }

  async function search<T>(turnId: string, result: T): Promise<T> {
    const allowed = (await scope(turnId))?.apps;
    if (!allowed || !result || typeof result !== 'object') return result;
    const connected = await options.apps();
    const found = result as {
      tools?: Record<string, unknown>;
      suggestions?: Array<{ primaryToolSlugs: string[] }>;
      accounts?: Array<{ connectionId?: string; service?: string }>;
      discovered?: Array<{ connectionId?: string; service?: string }>;
    };
    const mine = (account: { connectionId?: string; service?: string }) =>
      permits(allowed, { slug: account.service, connectionId: account.connectionId });
    const discovered = found.discovered?.filter(mine);
    const slugs = [...connected.map((app) => app.slug), ...allowed];
    const usable = (name: string) => {
      if (name.startsWith('CONNECTED_')) return Boolean(discovered?.length);
      const slug = serviceOf(slugs, name);
      return (
        slug !== undefined &&
        (allowed.includes(slug) ||
          connected.some((app) => app.slug === slug && permits(allowed, app)))
      );
    };
    const tools = Object.fromEntries(
      Object.entries(found.tools ?? {}).filter(([name]) => usable(name)),
    );
    return {
      ...found,
      ...(found.tools ? { tools } : {}),
      ...(found.suggestions
        ? {
            suggestions: found.suggestions.filter((suggestion) =>
              suggestion.primaryToolSlugs.every((name) => Object.hasOwn(tools, name)),
            ),
          }
        : {}),
      ...(found.accounts ? { accounts: found.accounts.filter(mine) } : {}),
      ...(discovered ? { discovered } : {}),
    } as T;
  }

  async function connections<T>(args: Connections, run: () => Promise<T>): Promise<T> {
    const [action, service, turn, , , , connectionId] = args;
    const bot = turn && (await scope(turn.turnId));
    const allowed = bot?.apps;
    if (!allowed) return run();
    if (
      action === 'propose' ||
      (action === 'connect' && !permits(allowed, { slug: service, connectionId }))
    )
      throw refused(
        `The owner limited ${bot.name} to ${appNames(allowed, await options.apps())}, so it can't connect ${service ?? 'another app'}. The owner can connect it on the Apps page or in Nod's chat, then allow it in this bot's settings.`,
      );
    const result = await run();
    if (action === 'list' && Array.isArray(result))
      return result.filter(
        (item: Found & { savedLogin?: unknown }) =>
          item?.savedLogin || item?.slug === undefined || permits(allowed, item),
      ) as T;
    const services = (result as { services?: Array<{ slug: string; connections?: Found[] }> })
      ?.services;
    if (action !== 'discover' || !services) return result;
    return {
      ...result,
      services: services.map((entry) => ({
        ...entry,
        connections: entry.connections?.filter((item) =>
          permits(allowed, { slug: entry.slug, connectionId: item.connectionId }),
        ),
      })),
    };
  }

  async function assertSkill(turnId: string, name: unknown) {
    const bot = await scope(turnId);
    if (!bot?.skills || (typeof name === 'string' && usableSkill(bot.skills, name))) return;
    throw refused(
      `The owner limited ${bot.name} to these skills: ${skillNames(bot.skills)}. ${typeof name === 'string' ? `${name} is not one of them` : 'It cannot add others'}. Only the owner can change that, in this bot's settings.`,
    );
  }

  const usableSkill = (allowed: string[], name: string) =>
    alwaysOn.has(name) || allowed.includes(name);

  async function managed(turnId: string, action: string, args: Record<string, unknown>) {
    if (action.startsWith('skill_')) return assertSkill(turnId, args.name);
    if (action !== 'jobs' && action !== 'pages') return;
    const guides = [...(library.core ?? []), ...library.catalog.map(({ name }) => name)].filter(
      (name) => guideTools(library, name).includes(action),
    );
    const allowed = (await scope(turnId))?.skills;
    if (allowed && guides.length && !guides.some((name) => usableSkill(allowed, name)))
      return assertSkill(turnId, guides[0]);
  }

  async function overlays<T>(turnId: string, result: T): Promise<T> {
    const allowed = Array.isArray(result) ? (await scope(turnId))?.skills : undefined;
    return allowed
      ? ((result as Array<{ name: string }>).filter(({ name }) => allowed.includes(name)) as T)
      : result;
  }

  async function confirmed(turnId: string, action: string, args: Record<string, unknown>) {
    if (action === 'NOD_skill_add') return assertSkill(turnId, args.name);
    if (!action.startsWith('NOD_')) return assertApp(turnId, action, args);
  }

  async function narrow(context: RuntimeContext): Promise<RuntimeContext> {
    const [bot, privacy] = await Promise.all([scope(context.turnId), privateBots(pool, ownerId)]);
    const reader = context.bot?.id ?? null;
    const memory = reader ? privacy.get(reader)?.mode : undefined;
    const readable = readableBy(privacy, reader);
    const closed = [...privacy].flatMap(([id, { name, removed }]) =>
      removed || readable({ bot: id }) ? [] : [name],
    );
    const { apps, skills } = bot ?? {};
    if (!apps && !skills && !memory && !closed.length) return context;
    return {
      ...context,
      limits: {
        ...(apps ? { apps } : {}),
        ...(skills ? { skills } : {}),
        ...(memory ? { memory } : {}),
        ...(closed.length ? { closed } : {}),
      },
      ...(apps && context.connectedApps
        ? { connectedApps: context.connectedApps.filter((app) => permits(apps, app)) }
        : {}),
      ...(apps && context.mcpServers
        ? {
            mcpServers: context.mcpServers.filter((server) =>
              permits(apps, { slug: server.service, connectionId: server.connectionId }),
            ),
          }
        : {}),
      ...(skills && context.learnedSkills
        ? { learnedSkills: context.learnedSkills.filter(({ name }) => skills.includes(name)) }
        : {}),
    };
  }

  async function readsMail(connectionId: string) {
    const turnId = acting.getStore()?.turnId;
    if (turnId) await assertApp(turnId, readMail, { connectionId });
  }

  async function runJobs<T>(turnId: string, request: unknown, run: () => Promise<T>): Promise<T> {
    const listing = mailActions.has((request as { action?: unknown } | undefined)?.action);
    const allowed = listing ? (await scope(turnId))?.apps : undefined;
    if (allowed) {
      const { rows } = await pool.query<{ id: string | null }>(
        'SELECT mail_account AS id FROM job_profile WHERE owner_id=$1',
        [ownerId],
      );
      const chosen = rows[0]?.id;
      if (
        chosen ||
        !(await options.apps()).some((app) => app.slug === 'gmail' && permits(allowed, app))
      )
        await assertApp(turnId, readMail, chosen ? { connectionId: chosen } : {});
    }
    return acting.run({ turnId, listing }, run);
  }

  async function mailboxes<T extends { id: string }>(all: T[]): Promise<T[]> {
    const at = acting.getStore();
    const allowed = at?.listing ? (await scope(at.turnId))?.apps : undefined;
    return allowed
      ? all.filter(({ id }) => permits(allowed, { slug: 'gmail', connectionId: id }))
      : all;
  }

  function registerRoutes(app: FastifyInstance) {
    app.get('/api/bots/choices', choices);
  }

  return {
    check,
    review,
    assertApp,
    search,
    connections,
    managed,
    overlays,
    confirmed,
    narrow,
    runJobs,
    readsMail,
    mailboxes,
    registerRoutes,
  };
}
