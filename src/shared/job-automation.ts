import type { JobProfileNeed } from './jobs';

export type JobAutomationReason =
  | { key: 'model' | 'paused' | 'limit_off' | 'mail' | 'cv' }
  | { key: 'limit_reached'; daily: number }
  | { key: 'profile'; missing: JobProfileNeed[] }
  | { key: 'quiet'; until: string | null }
  | { key: 'rule'; state: 'missing' | 'checking' | 'unknown' };

export type JobAutomation = {
  applies: boolean;
  opensChats: boolean;
  reasons: JobAutomationReason[];
};
