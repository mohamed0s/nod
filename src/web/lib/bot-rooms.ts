import { nodSeat } from '../../shared/bot-rooms';
import type { Turn } from '../../shared/contracts';
import type { Bot } from './bots';

export const openRoomDialog = (id?: string) =>
  window.dispatchEvent(new CustomEvent('nod:room', { detail: id }));

export const roomBots = (room: Bot): Bot[] =>
  (room.room?.members ?? []).map(({ id, name, job, avatar }) => ({
    ...room,
    room: undefined,
    id: id ?? nodSeat,
    name,
    job,
    avatar,
  }));

const speaking = (room: Bot, turn: Turn | undefined) =>
  roomBots(room).find(({ id }) => id === turn?.speakerBotId);

export function roomWorker(room: Bot, turns: Turn[]) {
  const turn = turns.find(({ status, speakerBotId }) => status === 'running' && speakerBotId);
  if (!turn) return room;
  return turn.speakerBotId === nodSeat ? undefined : (speaking(room, turn) ?? room);
}

export function speakerOf(room: Bot, turn: Turn | undefined) {
  const bot = speaking(room, turn);
  return bot ? { speakerBotId: bot.id === nodSeat ? null : bot.id, speakerName: bot.name } : {};
}
