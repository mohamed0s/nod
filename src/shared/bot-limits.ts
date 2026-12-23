export const basicGuides: readonly string[] = ['nod', 'visual-replies'];
export const botLimitSize = 200;

const ownTools: Record<string, readonly string[]> = { 'job-search': ['jobs'] };

export const guideTools = (
  library: { tools?(name: string): readonly string[] },
  name: string,
): readonly string[] => [...(library.tools?.(name) ?? []), ...(ownTools[name] ?? [])];

export const botMemories = ['shared', 'private', 'separate'] as const;
export type BotMemory = (typeof botMemories)[number];

export interface BotLimits {
  apps?: string[] | null;
  skills?: string[] | null;
  memory?: BotMemory;
}

export interface BotChoices {
  apps: Array<{ slug: string; name: string; accounts: Array<{ id: string; label: string }> }>;
  skills: Array<{ name: string; title: string; own: boolean }>;
}
