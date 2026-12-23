export const roomLimits = { members: 8, hops: 4, turnsPerHour: 60 } as const;
export const roomAvatar = '🏠';
export const nodSeat = 'nod';

export interface RoomMember {
  id: string | null;
  name: string;
  job: string;
  avatar: string;
}

const wordy = /[\p{L}\p{N}_]/u;

function mentionsOf(text: string, name: string) {
  const needle = `@${name.toLowerCase()}`;
  const found: Array<{ from: number; to: number }> = [];
  for (let at = text.indexOf(needle); at >= 0; at = text.indexOf(needle, at + 1)) {
    const to = at + needle.length;
    if (!wordy.test(text[at - 1] ?? '') && !wordy.test(text[to] ?? ''))
      found.push({ from: at, to });
  }
  return found;
}

export const namesSomeone = (text: string) => /(^|[^\p{L}\p{N}_])@[\p{L}\p{N}_]/u.test(text);

export function addressed<T extends { name: string }>(
  text: string,
  members: T[],
  from: 'message' | 'reply' | 'bot',
) {
  let rest = text.toLowerCase();
  if (from !== 'bot' && mentionsOf(rest, 'everyone').length) return members;
  const hit = new Set<T>();
  const longest = members.toSorted((a, b) => b.name.length - a.name.length);
  for (const member of longest)
    for (const { from, to } of mentionsOf(rest, member.name)) {
      hit.add(member);
      rest = `${rest.slice(0, from)}${' '.repeat(to - from)}${rest.slice(to)}`;
    }
  if (from === 'message' && !hit.size) {
    const start = rest.trimStart();
    const first = longest.find(
      ({ name }) => start.startsWith(name.toLowerCase()) && !wordy.test(start[name.length] ?? ''),
    );
    if (first) hit.add(first);
  }
  return members.filter((member) => hit.has(member));
}
