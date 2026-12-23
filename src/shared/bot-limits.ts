export const basicGuides: readonly string[] = ['nod', 'visual-replies'];
export const botLimitSize = 200;

const ownTools: Record<string, readonly string[]> = { 'job-search': ['jobs'] };

export const guideTools = (
  library: { tools?(name: string): readonly string[] },
  name: string,
): readonly string[] => [...(library.tools?.(name) ?? []), ...(ownTools[name] ?? [])];

export interface BotLimits {
  apps?: string[] | null;
  skills?: string[] | null;
}

export interface BotChoices {
  apps: Array<{ slug: string; name: string; accounts: Array<{ id: string; label: string }> }>;
  skills: Array<{ name: string; description: string; own: boolean }>;
}
