import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { JobMailMessage } from '../ports/job-mail.ts';
import { logFailure } from './failure-log.ts';
import {
  jobBoards,
  jobMailSenders,
  senderChecked,
  within,
  type JobMailAccess,
} from './job-mail.ts';
import { fold } from './job-urls.ts';
import { alertPostings, type JobCandidate } from './jobs-parsers.ts';
import { failure, type Query } from './jobs-shared.ts';
import { redactSecretText } from './redaction.ts';

const day = 86_400_000;
const firstLookBack = 2 * day;
const lookBack = 7 * day;
const overlap = 60 * 60_000;
const mostListed = 500;
const mostEmails = 100;
const readTimeout = 60_000;

const jobMail = [...jobMailSenders.accept, ...jobMailSenders.message];
const alertWords = [
  'jobs',
  'new job',
  'job alert',
  'job alerts',
  'jobalert',
  'jobalerts',
  'job matches',
  'job recommendations',
  'vacancies',
  'وظائف',
  'الوظائف',
  'وظيفة جديدة',
  'فرص عمل',
];
const foldedWords = alertWords.map(fold);
const notAnAlert =
  /^\s*re\s*:|^indeed application\b|\byour application\b|\bapplication (?:sent|submitted|received|viewed|update|status|confirmation)\b|\bthank(?:s| you) for applying\b|\binterview\b/i;

export const alertStates = [
  'alerts',
  'withoutJobs',
  'notAlerts',
  'unverified',
  'unreadable',
] as const;
type AlertMail = {
  id: string;
  date: string;
  state: (typeof alertStates)[number];
  rows: JobCandidate[];
};

function alertSearch(after: number) {
  const any = [
    ...jobBoards.map((board) => `from:${board}`),
    ...alertWords.flatMap((word) => [`from:"${word}"`, `subject:"${word}"`]),
  ];
  return [
    `{${any.join(' ')}}`,
    ...jobMail.map((sender) => `-from:${sender}`),
    `after:${Math.floor(after / 1000)}`,
  ].join(' ');
}

function isAlert(mail: JobMailMessage) {
  const [local = '', host = ''] = (mail.sender ?? '').split('@');
  if (!host || jobMail.includes(mail.sender!) || notAnAlert.test(mail.subject)) return false;
  const words = ` ${fold(`${mail.senderName} ${local} ${mail.subject}`)} `;
  return (
    jobBoards.some((board) => within(host, board)) ||
    foldedWords.some((word) => words.includes(` ${word} `))
  );
}

function alertMail(id: string, mail: JobMailMessage | undefined): AlertMail {
  const date = new Date(Math.min(mail?.receivedAt ?? Date.now(), Date.now())).toISOString();
  const left = (state: AlertMail['state']): AlertMail => ({ id, date, state, rows: [] });
  if (!mail) return left('unreadable');
  if (!isAlert(mail)) return left('notAlerts');
  const { authenticatedDomain, signedDomains } = mail;
  const checked = senderChecked({
    address: mail.sender!,
    authenticatedDomain,
    signedDomains: [...signedDomains, authenticatedDomain ?? ''],
  });
  if (!checked) return left('unverified');
  try {
    const rows = alertPostings({ date, html: mail.html, text: mail.text });
    return rows.length ? { id, date, state: 'alerts', rows } : left('withoutJobs');
  } catch (error) {
    logFailure('job_alert_unreadable', error);
    return left('unreadable');
  }
}

const reason = (error: unknown) =>
  redactSecretText(error instanceof Error ? error.message : String(error)).replace(/[.\s]*$/, '');

export type JobAlerts = ReturnType<typeof createJobAlerts>;

export function createJobAlerts(options: {
  pool: Pool;
  ownerId: string;
  mailboxes?: () => Promise<Array<{ id: string; address: string }>>;
  mail?: JobMailAccess;
}) {
  const { pool, ownerId } = options;

  async function mailbox() {
    const accounts = await (options.mailboxes?.() ?? Promise.resolve([])).catch((error) => {
      throw failure(`Nod couldn't list the connected Gmail accounts: ${reason(error)}.`, 502);
    });
    const { rows } = await pool.query<{ mail_account: string | null }>(
      'SELECT mail_account FROM job_profile WHERE owner_id=$1',
      [ownerId],
    );
    const chosen = rows[0]?.mail_account;
    if (chosen && !accounts.some((entry) => entry.id === chosen))
      throw failure(
        "The Gmail account chosen under Job mail on the Sources tab of the Jobs page isn't connected any more. Ask the owner to reconnect it on the Apps page, or to choose another one there.",
        409,
      );
    if (chosen) return chosen;
    if (accounts.length === 1) return accounts[0]!.id;
    throw failure(
      accounts.length
        ? "More than one Gmail account is connected, and none is chosen for the job search. Ask the owner which one gets LinkedIn's emails and their job alerts, then save it with mail_setup {account}, or ask them to choose it under Job mail on the Sources tab of the Jobs page."
        : 'No Gmail account is connected, so there are no job alerts to read. The owner can connect Gmail on the Apps page, or turn Job-alert emails off on the Sources tab.',
      409,
    );
  }

  return {
    async read(lastRead: string | null, signal?: AbortSignal) {
      const { mail } = options;
      if (!mail) throw failure("Nod can't read Gmail for job alerts on this server.", 503);
      const account = await mailbox();
      const now = Date.now();
      const since = lastRead ? now - Date.parse(lastRead) + overlap : 0;
      const after = now - Math.min(lookBack, Math.max(firstLookBack, since));
      const limit = AbortSignal.timeout(readTimeout);
      const stop = signal ? AbortSignal.any([limit, signal]) : limit;
      const answered = async <T>(what: string, answer: Promise<T>) => {
        try {
          return await answer;
        } catch (error) {
          if (signal?.aborted) throw error;
          throw failure(
            `Nod couldn't ${what}: ${limit.aborted ? `Gmail didn't answer within ${readTimeout / 1000} seconds` : reason(error)}. No alert was marked as read, so the next run tries them again.`,
            502,
          );
        }
      };
      const { ids } = await answered(
        'search Gmail for job alerts',
        mail.list(account, alertSearch(after), mostListed, stop),
      );
      const known = new Set(
        (
          await pool.query<{ source_ref: string }>(
            "SELECT source_ref FROM job_events WHERE owner_id=$1 AND source='gmail-alert' AND source_ref=ANY($2::text[])",
            [ownerId, ids],
          )
        ).rows.map((row) => row.source_ref),
      );
      const fresh = ids.filter((id) => !known.has(id));
      const chosen = fresh.slice(0, mostEmails);
      const mails = chosen.length
        ? await answered(
            'read the job alerts in Gmail',
            mail.read(account, chosen, stop, { html: true }),
          )
        : [];
      const waiting = fresh.length - chosen.length;
      return {
        emails: chosen
          .map((id) =>
            alertMail(
              id,
              mails.find((entry) => entry.id === id),
            ),
          )
          .sort((a, b) => a.date.localeCompare(b.date)),
        seenBefore: ids.length - fresh.length,
        waiting,
        readUpTo: new Date(waiting ? after : now),
      };
    },
    async claim(client: Query, emails: AlertMail[]) {
      const claimed: AlertMail[] = [];
      for (const email of emails) {
        const { rowCount } = await client.query(
          `INSERT INTO job_events(id,owner_id,kind,source,source_ref,detail,created_at)
           VALUES($1,$2,'job_alert','gmail-alert',$3,$4,$5)
           ON CONFLICT (owner_id,source,source_ref) DO NOTHING`,
          [randomUUID(), ownerId, email.id, email.state, email.date],
        );
        if (rowCount) claimed.push(email);
      }
      return claimed;
    },
  };
}
