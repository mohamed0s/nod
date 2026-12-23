import type { JobAutomation, JobAutomationReason } from '../../shared/job-automation';
import type { JobProfileNeed } from '../../shared/jobs';
import { pageDataCache } from '../lib/page-data-cache';

export const automationPath = '/api/jobs/automation';
export const refreshAutomation = () => void pageDataCache.refresh(automationPath, true);

const needLabels: Record<JobProfileNeed, string> = {
  name: 'your name',
  intro: 'your introduction',
  targetRoles: 'a target role',
  regions: 'a region',
  programmes: 'a programme with a track',
  tracks: 'a track for one of your programmes',
};
export const listed = new Intl.ListFormat('en', { type: 'conjunction' });
export const needsText = (needs: JobProfileNeed[]) =>
  listed.format(needs.map((need) => needLabels[need]));

export function blockedBy(reason: JobAutomationReason) {
  switch (reason.key) {
    case 'model':
      return 'no model is set up';
    case 'paused':
      return 'Proactive work is off';
    case 'limit_off':
      return 'the daily limit for it is 0';
    case 'limit_reached':
      return `it already started ${reason.daily} today, your daily limit`;
    case 'cv':
      return 'there is no main CV with text';
    case 'profile':
      return `your profile still needs ${needsText(reason.missing)}`;
    default:
      return null;
  }
}

export function automaticText(automation: JobAutomation | null, daily: string, open: boolean) {
  if (!automation) return '';
  if (!automation.opensChats)
    return `Nod doesn't open an apply chat by itself right now, because ${listed.format(automation.reasons.flatMap((reason) => blockedBy(reason) ?? []))}. You can still tick No luck, apply here.`;
  const rule = automation.reasons.find((reason) => reason.key === 'rule');
  return `${open ? 'Nod' : 'Once it has an open posting, Nod'} opens one chat by itself, for at most ${daily} a day${
    rule?.state === 'missing'
      ? ', but it only chooses the postings there until one of your rules lets it apply.'
      : ", to apply on the company's own careers site, and asks you before each final Submit while your rule says so."
  }`;
}
