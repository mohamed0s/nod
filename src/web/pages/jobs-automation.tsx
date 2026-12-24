import type { JobAutomation, JobAutomationReason } from '../../shared/job-automation';
import type { JobProfileNeed } from '../../shared/jobs';
import { usePageData } from '../hooks/use-page-data';
import { formatDateTime, useDateFormat } from '../lib/date-format';
import { navigate } from '../lib/navigation';
import { pageDataCache } from '../lib/page-data-cache';
import { Button, Notice } from '../ui/ui';
import { openJobs } from './jobs-address';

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
    case 'mail':
      return 'it hasn’t read your latest job mail yet, so it could miss an accept';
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
  if (!automation.opensChats) {
    const why = listed.format(automation.reasons.flatMap((reason) => blockedBy(reason) ?? []));
    const model = automation.reasons.some((reason) => reason.key === 'model');
    return `Nod doesn't start an apply task by itself right now, because ${why}.${model ? '' : ' You can still tick No luck, apply here.'}`;
  }
  const rule = automation.reasons.find((reason) => reason.key === 'rule');
  return `${open ? 'Nod' : 'Once it has an open posting, Nod'} starts one task by itself, for at most ${daily} a day${
    rule?.state === 'missing'
      ? ', but it only chooses the postings there until one of your rules lets it apply.'
      : ", to apply on the company's own careers site, and asks you before each final Submit while your rule says so."
  }`;
}

const applyRule =
  'When a company is marked no luck, apply to its matching jobs on its own careers site with a tailored CV. Ask me before the final Submit.';

function Reason({ reason, onAsk }: { reason: JobAutomationReason; onAsk(text: string): void }) {
  const format = useDateFormat();
  const line = (text: string, fix?: { label: string; go(): void }) => (
    <li>
      <span>{text}</span>
      {fix && (
        <Button size="sm" variant="ghost" onClick={fix.go}>
          {fix.label}
        </Button>
      )}
    </li>
  );
  const settings = { label: 'Open Settings', go: () => navigate('/settings/notifications') };
  const profile = { label: 'Open Profile', go: () => openJobs('profile') };
  switch (reason.key) {
    case 'model':
      return line('No model is set up.', {
        label: 'Open Models',
        go: () => navigate('/settings/models'),
      });
    case 'paused':
      return line('Proactive work is off, so Nod starts nothing by itself.', settings);
    case 'limit_off':
      return line('Apply tasks Nod starts by itself a day is set to 0.', profile);
    case 'limit_reached':
      return line(
        `Nod already started ${reason.daily} today, your daily limit. It goes on tomorrow.`,
        profile,
      );
    case 'mail':
      return line(
        'Nod hasn’t read your latest job mail yet, so it could miss an accept. It goes on after the next check that works.',
        { label: 'Open Sources', go: () => openJobs('sources') },
      );
    case 'cv':
      return line('There is no main CV with text yet.', {
        label: 'Open CVs',
        go: () => openJobs('cvs'),
      });
    case 'profile':
      return line(`Your profile still needs ${needsText(reason.missing)}.`, profile);
    case 'quiet':
      return line(
        `It’s quiet hours${reason.until ? ` until ${formatDateTime(reason.until, format)}` : ''}. An apply task started now waits until they end.`,
        settings,
      );
    case 'rule':
      if (reason.state === 'checking')
        return line('Nod is checking whether one of your rules lets it apply.');
      if (reason.state === 'unknown')
        return line(
          'Nod couldn’t check whether one of your rules lets it apply. It tries again later.',
          { label: 'Show my rules', go: () => onAsk('Show my rules') },
        );
      return line(
        `None of your rules lets Nod apply by itself, so it only chooses the postings. The rule: “${applyRule}”`,
        { label: 'Add this rule', go: () => onAsk(`Add this to my rules: ${applyRule}`) },
      );
  }
}

export function Automation({ onAsk }: { onAsk(text: string): void }) {
  const { data, error } = usePageData<JobAutomation>(automationPath);
  if (error) return <Notice>Could not check whether Nod can apply by itself. {error}</Notice>;
  if (!data) return null;
  return (
    <details className="jobs-automation">
      <summary>
        <strong>Automation</strong>{' '}
        {data.applies
          ? 'Nod can apply by itself.'
          : `Nod can’t apply by itself right now: ${data.reasons.length} ${data.reasons.length === 1 ? 'reason' : 'reasons'}.`}
      </summary>
      <p className="jobs-meta">
        When a company counts as no luck, Nod can apply on its own careers site without being asked.
        Ticking No luck, apply here on a company works either way.
      </p>
      {data.reasons.length > 0 && (
        <ul role="list">
          {data.reasons.map((reason) => (
            <Reason key={reason.key} reason={reason} onAsk={onAsk} />
          ))}
        </ul>
      )}
    </details>
  );
}
