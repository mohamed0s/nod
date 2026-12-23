import { EventEmitter } from 'node:events';
import type { Activity } from '../shared/contracts.ts';

type DeltaEvent = {
  type: 'delta';
  ownerId: string;
  channel: string;
  threadId: string;
  turnId: string;
  botId?: string | null;
  text: string;
  streamId?: string;
  done?: boolean;
  taskId?: string;
};
type ActivityEvent = { type: 'activity'; ownerId: string; items: Activity[] };
type OwnerEvent = { type: 'jobs' | 'pages'; ownerId: string };
type TraceEvent = { type: 'trace'; ownerId: string; turnId: string };
type ChromeEvent = { type: 'chrome'; ownerId: string };
export type ServerEvent =
  | { type: 'refresh' }
  | { type: 'working' }
  | DeltaEvent
  | ActivityEvent
  | OwnerEvent
  | TraceEvent
  | ChromeEvent;

export const events = new EventEmitter<{ event: [ServerEvent] }>();
events.setMaxListeners(50);
export function refresh() {
  events.emit('event', { type: 'refresh' });
}
export function working() {
  events.emit('event', { type: 'working' });
}
export function delta(event: Omit<DeltaEvent, 'type'>) {
  events.emit('event', { type: 'delta', ...event });
}
export function jobsChanged(ownerId: string) {
  events.emit('event', { type: 'jobs', ownerId });
}
export function pagesChanged(ownerId: string) {
  events.emit('event', { type: 'pages', ownerId });
}
