import { useState } from 'react';
import type { JobMailCount, JobMailView } from '../../shared/job-mail';
import { Button, Field, Loading, Notice } from '../ui/ui';
import { usePageData } from '../hooks/use-page-data';
import { api, errorMessage, post } from '../lib/api';
import { formatDateTime, useDateFormat } from '../lib/date-format';
import { navigate } from '../lib/navigation';
import { pageDataCache } from '../lib/page-data-cache';

export const mailPath = '/api/jobs/mail';
const setupPath = '/api/jobs/setup';
const scheduleRequest = (address: string) =>
  `Set up the Job mail schedule: check my job mail in ${address} every 30 minutes from 8:00 to 22:30, and message me only about accepts or replies you can't match, or a problem. That's the Gmail account linked to my LinkedIn; I chose it on the Jobs page.`;

export function refreshJobMail() {
  void pageDataCache.refresh(mailPath, true);
}

const countLabels: Array<[JobMailCount, string, string]> = [
  ['accepted', 'accept', 'accepts'],
  ['personReplies', 'reply on LinkedIn', 'replies on LinkedIn'],
  ['employerReplies', 'employer reply', 'employer replies'],
  ['already', 'already up to date', 'already up to date'],
  ['seenBefore', 'read before', 'read before'],
  ['toAsk', 'not matched', 'not matched'],
  ['unverified', 'failed the sender check', 'failed the sender check'],
  ['misaddressed', 'sent to another address', 'sent to another address'],
  ['withheld', 'withheld', 'withheld'],
  ['noHeaders', 'without headers', 'without headers'],
  ['ignored', 'not job mail', 'not job mail'],
  ['unreadable', 'unreadable', 'unreadable'],
];

type Ask = (text: string) => void;

export function MailSetup({ view, onAsk }: { view: JobMailView; onAsk: Ask }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const choose = async (account: string) => {
    setBusy(true);
    setError('');
    try {
      const next = await api<JobMailView>(mailPath, {
        method: 'PUT',
        body: JSON.stringify({ account: account || null, revision: view.revision }),
      });
      pageDataCache.update<JobMailView>(mailPath, () => next);
      void pageDataCache.refresh(setupPath, true);
    } catch (cause) {
      setError(errorMessage(cause));
      refreshJobMail();
    } finally {
      setBusy(false);
    }
  };
  const { account, schedule } = view;
  return (
    <>
      {view.accounts.length ? (
        <Field
          label="Gmail account linked to LinkedIn"
          hint="Nod never guesses: it reads job mail only in the account you choose."
        >
          <select
            className="input"
            aria-label="Gmail account linked to LinkedIn"
            value={account?.id ?? ''}
            disabled={busy}
            onChange={(event) => void choose(event.target.value)}
          >
            <option value="">Not chosen</option>
            {view.accounts.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.address}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <div className="jobs-actions jobs-mail-setup">
          <span className="jobs-meta">Connect the Gmail account linked to your LinkedIn.</span>
          <Button size="sm" variant="secondary" onClick={() => navigate('/apps')}>
            Open Apps
          </Button>
        </div>
      )}
      {view.accountGone && (
        <Notice>
          The account you chose isn't connected anymore. Reconnect it on the Apps page, or choose
          another.
        </Notice>
      )}
      {(schedule || view.accounts.length > 0) && (
        <div className="jobs-actions jobs-mail-setup">
          <span className="jobs-meta">
            {schedule?.enabled
              ? `Schedule "${schedule.title}" is on. It checks every 30 minutes and skips the run when the account has no new mail.`
              : schedule
                ? `Schedule "${schedule.title}" is paused, so Nod doesn't notice accepts by email.`
                : account
                  ? 'The button asks Nod in chat to check it every 30 minutes from 8:00 to 22:30.'
                  : 'Choose the account first. Then Nod can check it every 30 minutes.'}
          </span>
          {schedule && !schedule.enabled && (
            <Button size="sm" variant="secondary" onClick={() => navigate('/tasks')}>
              Open Scheduled
            </Button>
          )}
          {!schedule && (
            <Button
              size="sm"
              disabled={!account || busy}
              onClick={() => account && onAsk(scheduleRequest(account.address))}
            >
              Check it every 30 minutes
            </Button>
          )}
        </div>
      )}
      {error && <Notice>{error}</Notice>}
    </>
  );
}

export function JobMail({ onAsk }: { onAsk: Ask }) {
  const format = useDateFormat();
  const data = usePageData<JobMailView>(mailPath);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState('');
  if (data.error) return <Notice>Could not load the job mail settings. {data.error}</Notice>;
  if (!data.data) return <Loading label="Loading job mail…" />;
  const view = data.data;
  const check = async () => {
    setChecking(true);
    setError('');
    try {
      const next = await post<JobMailView>(`${mailPath}/check`);
      pageDataCache.update<JobMailView>(mailPath, () => next);
    } catch (cause) {
      setError(errorMessage(cause));
      refreshJobMail();
    } finally {
      setChecking(false);
    }
  };
  const run = view.lastRun;
  const counts = run
    ? countLabels.flatMap(([key, one, many]) =>
        run.counts[key] ? [`${run.counts[key]} ${run.counts[key] === 1 ? one : many}`] : [],
      )
    : [];
  return (
    <section className="saved-plan jobs-sources" aria-labelledby="jobs-mail-title">
      <h2 id="jobs-mail-title">Job mail</h2>
      <p className="jobs-meta">
        Nod reads LinkedIn's accept and message emails and replies from companies you applied to or
        contacted, in the Gmail account linked to your LinkedIn. It only records them and tells you:
        it never replies or changes your calendar.
      </p>
      <MailSetup view={view} onAsk={onAsk} />
      {view.account && (
        <div className="jobs-actions">
          <Button size="sm" variant="secondary" disabled={checking} onClick={() => void check()}>
            {checking ? 'Checking…' : 'Check now'}
          </Button>
        </div>
      )}
      {error && !view.lastFailure && <Notice>{error}</Notice>}
      {view.lastFailure && (
        <Notice>
          The last check, {formatDateTime(view.lastFailure.at, format)}, didn't work.{' '}
          {view.lastFailure.reason} If it happens again, reconnect this Gmail account on the Apps
          page.
        </Notice>
      )}
      {run ? (
        <>
          <p className="jobs-meta">
            {view.lastFailure ? 'Last good check' : 'Last run'} {formatDateTime(run.at, format)}:{' '}
            {run.counts.emails
              ? `${run.counts.emails} ${run.counts.emails === 1 ? 'email' : 'emails'}${counts.length ? `, ${counts.join(', ')}` : ''}.`
              : 'no new job mail.'}
          </p>
          {run.reasons.length > 0 && (
            <ul className="jobs-mail-run">
              {run.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
          )}
        </>
      ) : (
        <p className="muted">Nod hasn't read job mail yet.</p>
      )}
    </section>
  );
}
