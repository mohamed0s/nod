import type { RuntimeContext, SkillLibrary } from '../ports/agent.ts';
import { basicGuides, guideTools } from '../shared/bot-limits.ts';

export function limitedLibrary(
  library: SkillLibrary | undefined,
  limits: RuntimeContext['limits'],
) {
  const allowed = limits?.skills;
  if (!library || !allowed) return { library, refused: new Set<string>() };
  const usable = (name: string) =>
    Boolean(library.core?.includes(name)) || basicGuides.includes(name) || allowed.includes(name);
  const toolsOf = (names: string[]) => names.flatMap((name) => guideTools(library, name));
  const names = [...(library.core ?? []), ...library.catalog.map(({ name }) => name)];
  const kept = new Set(toolsOf(names.filter(usable)));
  return {
    library: {
      ...library,
      catalog: library.catalog.filter(({ name }) => usable(name)),
      read(name: string, file?: string) {
        if (!usable(name)) throw new Error(`The owner did not allow this bot the guide ${name}.`);
        return library.read(name, file);
      },
      tools: (name: string) => (usable(name) ? (library.tools?.(name) ?? []) : []),
    } satisfies SkillLibrary,
    refused: new Set(toolsOf(names).filter((tool) => !kept.has(tool))),
  };
}

export function limitsNote({ limits }: Pick<RuntimeContext, 'limits'>) {
  if (!limits) return '';
  const limited = [limits.apps && 'connected apps', limits.skills && 'skills'].filter(Boolean);
  return [
    limited.length &&
      `The owner limited which ${limited.join(' and ')} this bot may use. The lists you see hold only those, and Nod refuses the others. When the work needs another one, name it and say that the owner can allow it in this bot's settings. Never work around the limit.`,
    limits.memory &&
      `The owner made your memory private. Only you and the owner can read the notes saved in this chat, and only you find this chat in history_search. Nod and the other bots can still read files and team/, so keep what those notes and this chat say out of them unless the owner asks you to share it. In your team note, keep Asked and Found general.${limits.memory === 'separate' ? " Your memory is also separate: you don't read Nod's or other bots' notes and chats." : ''}`,
    limits.closed?.length &&
      limits.memory !== 'separate' &&
      `${limits.closed.map((name) => JSON.stringify(name)).join(', ')} ${limits.closed.length === 1 ? 'keeps its' : 'keep their'} memory private, so you can't read those notes or chats. Say so when the owner asks about them.`,
  ]
    .filter(Boolean)
    .map((line) => `${line}\n`)
    .join('');
}
