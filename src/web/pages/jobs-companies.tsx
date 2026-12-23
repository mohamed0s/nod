import { useEffect, useId, useState } from 'react';
import {
  jobCompanyFilters,
  jobPersonStatuses,
  laterStatuses,
  type JobCompaniesView,
  type JobCompany,
  type JobCompanyFilter,
  type JobCompanyName,
  type JobCompanyView,
  type JobNoLuckResult,
  type JobDraft,
  type JobOpeningChoice,
  type JobOpeningOption,
  type JobOutcomeLabel,
  type JobPerson,
  type JobPersonStatus,
  type JobWaves,
} from '../../shared/job-companies';
import type { JobAutomation } from '../../shared/job-automation';
import type { JobAcceptsView } from '../../shared/job-mail';
import type { JobTemplatesView } from '../../shared/jobs';
import { ArrowLeft } from '../ui/icons';
import { Tabs } from '../ui/tabs';
import { Checkbox } from '../ui/check-controls';
import { Button, Field, Input, Loading, Notice } from '../ui/ui';
import { usePageData } from '../hooks/use-page-data';
import { api, errorMessage, post } from '../lib/api';
import { copyContent } from '../lib/clipboard';
import { formatDateTime, useDateFormat } from '../lib/date-format';
import { replaceNavigation } from '../lib/navigation';
import { pageDataCache } from '../lib/page-data-cache';
import { languageName, textDirection } from './jobs-language';
import { jobsPath, openJobs } from './jobs-address';
import { automaticText, automationPath, listed } from './jobs-automation';
import { DeleteButton, JobSearch, useKept } from './jobs-list';
import { OpeningSelect, openingHint } from './jobs-opening';
import { PostingCard } from './jobs-postings';

type Accept = JobAcceptsView['accepts'][number];
type Message = { kind: 'info' | 'success' | 'error'; text: string } | null;
type Limits = JobCompaniesView['limits'];

const acceptsPath = '/api/jobs/accepts';
const companyNames = '/api/jobs/companies/names';
let listPath = '';
let companyPath = '';

export function refreshCompanies() {
  if (listPath) void pageDataCache.refresh(listPath, true);
  if (companyPath) void pageDataCache.refresh(companyPath, true);
  void pageDataCache.refresh(acceptsPath, true);
}

const filterLabels: Record<JobCompanyFilter, string> = {
  all: 'All',
  waiting: 'Waiting for an accept',
  to_ask: 'Accepted, not asked yet',
  asked: 'Asked, no reply',
  replied: 'Replied',
  next_wave: 'Next wave',
  no_luck: 'No luck',
};
const emptyText: Record<JobCompanyFilter, string> = {
  all: 'No companies yet. They appear with the postings Nod finds and the people you invited.',
  waiting: 'Nobody you invited is waiting to accept.',
  to_ask: 'Nobody who accepted is waiting for your referral request.',
  asked: 'Nobody you asked is waiting to reply.',
  replied: 'No replies yet, from people you asked or from companies by email.',
  next_wave: 'No company is ready for its next wave of invites.',
  no_luck: 'No company counts as no luck.',
};
const statusLabels: Record<JobPersonStatus, string> = {
  invited: 'Invited',
  accepted: 'Accepted',
  asked: 'Asked',
  replied: 'Replied',
  referred: 'Referred',
  declined: 'Declined',
};

const draftStateLabels: Record<JobDraft['state'], string> = {
  filled: 'Template filled in',
  tailoring: 'Tailoring…',
  tailored: 'Tailored',
  failed: 'Not tailored',
  edited: 'Edited',
  missing: 'Needs details',
};

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

function waveText(waves: JobWaves, format: ReturnType<typeof useDateFormat>) {
  const limit = waves.today >= waves.daily ? "today's" : "this week's";
  const invite = (wave: string) =>
    `${wave}: ${
      waves.more
        ? `invite ${plural(waves.more, 'more person', 'more people')} today`
        : `${plural(waves.left, 'more person', 'more people')} to invite once ${limit} invite limit frees up`
    }${waves.until ? `. If you invite nobody else, Nod counts it as no luck on ${formatDateTime(waves.until, format)}.` : ''}`;
  if (waves.state === 'open') return invite(`Wave ${waves.wave}`);
  if (waves.state === 'next') return invite(`Wave ${waves.wave} can start`);
  if (waves.state === 'stopped') return 'Someone referred you here, so the waves stop.';
  if (waves.state === 'done') return `All ${waves.max} invited, and everyone had their chance.`;
  return `Wave ${waves.wave} is full. ${
    waves.until
      ? `The next one opens on ${formatDateTime(waves.until, format)} if nobody helps by then.`
      : waves.owed
        ? `It waits for you: ${plural(waves.owed, 'person', 'people')} accepted or replied.`
        : 'It waits for the people you invited.'
  }`;
}

function invitesText(invites: { today: number; week: number; daily: number; weekly: number }) {
  const counts = `Invites today: ${invites.today} of ${invites.daily}. This week: ${invites.week} of ${invites.weekly}.`;
  if (invites.today > invites.daily || invites.week > invites.weekly)
    return `${counts} That's past your ${invites.today > invites.daily ? 'daily' : 'weekly'} limit. Nod still logs every invite you send, but LinkedIn may restrict your account.`;
  return counts;
}

function peopleText(counts: JobCompany['counts']) {
  if (!counts.invited) return 'Nobody invited yet';
  return [
    `${counts.invited} invited`,
    `${counts.accepted} accepted`,
    `${counts.asked} asked`,
    `${counts.replied} replied`,
    ...(counts.referred ? [`${counts.referred} referred`] : []),
  ].join(' · ');
}

function postingsText(company: JobCompany) {
  return company.openPostings ? plural(company.openPostings, 'open posting') : 'No open postings';
}

const outcomeLabels: Record<JobOutcomeLabel, string> = {
  interview: 'Interview',
  rejection: 'Rejected',
  other: 'Email reply',
};
const outcomeWords: Record<JobOutcomeLabel, string> = {
  interview: 'an interview invite',
  rejection: 'a rejection',
  other: 'a reply',
};

function ReplyBadges({ company }: { company: JobCompany }) {
  return (
    <>
      {company.outcome && (
        <span
          className={`jobs-badge${company.outcome.label === 'interview' ? ' jobs-badge-main' : company.outcome.label === 'rejection' ? ' jobs-badge-warning' : ''}`}
          title="The last email this company sent you"
        >
          {outcomeLabels[company.outcome.label]}
        </span>
      )}
      {company.followUps > 0 && (
        <span className="jobs-badge jobs-badge-warning">
          {company.followUps === 1 ? 'Follow-up due' : `${company.followUps} follow-ups due`}
        </span>
      )}
    </>
  );
}

function NoLuckBadge({ company }: { company: JobCompany }) {
  if (!company.noLuck.value) return null;
  return (
    <span className="jobs-badge jobs-badge-warning">
      {company.noLuck.by === 'owner' ? 'No luck' : 'No luck · automatic'}
    </span>
  );
}

function CompanyCard({ company, onOpen }: { company: JobCompany; onOpen(id: string): void }) {
  const format = useDateFormat();
  return (
    <article className="saved-plan jobs-company">
      <div className="saved-plan-title">
        <h2 dir="auto">
          <button type="button" className="jobs-link-button" onClick={() => onOpen(company.id)}>
            {company.name}
          </button>
        </h2>
        {company.bestScore !== null && (
          <span className="jobs-badge jobs-badge-main" title="Best score of its open postings">
            {company.bestScore.toFixed(1)}
          </span>
        )}
        <NoLuckBadge company={company} />
        <ReplyBadges company={company} />
      </div>
      <p className="jobs-meta">
        {postingsText(company)} · {peopleText(company.counts)}
      </p>
      {!company.noLuck.value && <p className="jobs-meta">{waveText(company.waves, format)}</p>}
      {company.applyChat && <p className="jobs-meta">{applyChatText(company.applyChat)}</p>}
    </article>
  );
}

function AddPerson({
  company,
  onAdded,
}: {
  company?: { id: string; name: string };
  onAdded(person: JobPerson): void;
}) {
  const [open, setOpen] = useState(false);
  return open ? (
    <AddPersonForm
      company={company}
      onClose={() => setOpen(false)}
      onAdded={(person) => {
        setOpen(false);
        onAdded(person);
      }}
    />
  ) : (
    <div className="jobs-actions">
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        Add a person
      </Button>
    </div>
  );
}

function CompanyNames({ id }: { id: string }) {
  const known = usePageData<JobCompanyName[]>(companyNames);
  return (
    <datalist id={id}>
      {known.data?.map((entry) => (
        <option key={entry.id} value={entry.name} />
      ))}
    </datalist>
  );
}

function AddPersonForm({
  company,
  accept,
  onClose,
  onAdded,
}: {
  company?: { id: string; name: string };
  accept?: Accept;
  onClose(): void;
  onAdded(person: JobPerson): void;
}) {
  const listId = useId();
  const [form, setForm] = useState({
    profileUrl: '',
    company: '',
    name: accept?.name ?? '',
    status: 'invited' as 'invited' | 'accepted',
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  return (
    <form
      className="saved-plan form-stack jobs-add-person"
      onSubmit={async (event) => {
        event.preventDefault();
        setBusy(true);
        setError('');
        try {
          onAdded(
            await post<JobPerson>('/api/jobs/people', {
              profileUrl: form.profileUrl,
              name: form.name,
              ...(accept ? { accept: accept.id } : { status: form.status }),
              ...(company ? { companyId: company.id } : { company: form.company }),
            }),
          );
        } catch (cause) {
          setError(errorMessage(cause));
          setBusy(false);
        }
      }}
    >
      <Field label="LinkedIn profile link" hint="Nod only saves the link. It never opens LinkedIn.">
        <Input
          autoFocus
          value={form.profileUrl}
          maxLength={2048}
          placeholder="https://www.linkedin.com/in/example-name"
          onChange={(event) => setForm({ ...form, profileUrl: event.target.value })}
        />
      </Field>
      <div className="jobs-numbers">
        {!company && (
          <Field label="Company">
            <Input
              dir="auto"
              list={listId}
              value={form.company}
              maxLength={160}
              onChange={(event) => setForm({ ...form, company: event.target.value })}
            />
          </Field>
        )}
        <Field label="Name">
          <Input
            dir="auto"
            value={form.name}
            maxLength={160}
            onChange={(event) => setForm({ ...form, name: event.target.value })}
          />
        </Field>
        {!accept && (
          <Field label="Status">
            <select
              className="input"
              aria-label="Status"
              value={form.status}
              onChange={(event) =>
                setForm({ ...form, status: event.target.value as typeof form.status })
              }
            >
              <option value="invited">Invited</option>
              <option value="accepted">Accepted</option>
            </select>
          </Field>
        )}
      </div>
      {!company && <CompanyNames id={listId} />}
      {error && <Notice>{error}</Notice>}
      <div className="jobs-actions">
        <Button
          type="submit"
          size="sm"
          disabled={busy || !form.profileUrl.trim() || !(company || form.company.trim())}
        >
          {busy ? 'Adding…' : `Add${company ? ` to ${company.name}` : ''}`}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const wordsOf = (name: string) =>
  new Set(
    name
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );

function UnmatchedAccept({
  accept,
  people,
  onResolved,
  onAdded,
}: {
  accept: Accept;
  people: JobAcceptsView['people'];
  onResolved(view: JobAcceptsView): void;
  onAdded(person: JobPerson): void;
}) {
  const format = useDateFormat();
  const [personId, setPersonId] = useState('');
  const [adding, setAdding] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const name = accept.name || 'Someone, without a name in the email';
  const words = wordsOf(accept.name);
  const likely = (person: { name: string }) =>
    [...wordsOf(person.name)].filter((word) => words.has(word)).length;
  const resolve = async (method: 'POST' | 'DELETE', body?: unknown) => {
    setBusy(true);
    setError('');
    try {
      onResolved(
        await api<JobAcceptsView>(`${acceptsPath}/${accept.id}`, {
          method,
          ...(body ? { body: JSON.stringify(body) } : {}),
        }),
      );
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
      void pageDataCache.refresh(acceptsPath, true);
    }
  };
  return (
    <li>
      <div className="jobs-source-name">
        <span dir="auto">{name}</span>
        <span className="jobs-meta">
          Accepted on <time dateTime={accept.at}>{formatDateTime(accept.at, format)}</time>
        </span>
      </div>
      {adding ? (
        <AddPersonForm accept={accept} onClose={() => setAdding(false)} onAdded={onAdded} />
      ) : (
        <div className="jobs-actions">
          {people.length > 0 && (
            <>
              <select
                className="input"
                aria-label={`The person you invited who is ${name}`}
                value={personId}
                disabled={busy}
                onChange={(event) => setPersonId(event.target.value)}
              >
                <option value="">Choose who you invited</option>
                {[...people]
                  .sort((a, b) => likely(b) - likely(a))
                  .map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name} · {person.company}
                    </option>
                  ))}
              </select>
              <Button
                size="sm"
                disabled={busy || !personId}
                onClick={() => void resolve('POST', { personId })}
              >
                That’s them
              </Button>
            </>
          )}
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => setAdding(true)}>
            Add them
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void resolve('DELETE')}>
            Dismiss
          </Button>
        </div>
      )}
      {error && <Notice>{error}</Notice>}
    </li>
  );
}

function UnmatchedAccepts({ onAdded }: { onAdded(person: JobPerson): void }) {
  const data = usePageData<JobAcceptsView>(acceptsPath);
  if (data.error)
    return <Notice>Could not load the accepts Nod couldn’t match. {data.error}</Notice>;
  if (!data.data?.accepts.length) return null;
  const { accepts, people } = data.data;
  return (
    <section className="saved-plan jobs-sources" aria-labelledby="jobs-accepts-title">
      <h2 id="jobs-accepts-title">Accepts Nod couldn’t match</h2>
      <p className="jobs-meta">
        LinkedIn emailed you that these people accepted your invite, but Nod knows nobody you
        invited by that name, or more than one. Say who each one is, so Nod can prepare your
        message.
      </p>
      <ul className="jobs-accepts" role="list">
        {accepts.map((accept) => (
          <UnmatchedAccept
            key={accept.id}
            accept={accept}
            people={people}
            onResolved={(view) => {
              data.update(() => view);
              refreshCompanies();
            }}
            onAdded={onAdded}
          />
        ))}
      </ul>
    </section>
  );
}

function CompanyList({
  filter,
  search,
  onFilter,
  onSearch,
  onOpen,
}: {
  filter: JobCompanyFilter;
  search: string;
  onFilter(filter: JobCompanyFilter): void;
  onSearch(search: string): void;
  onOpen(id: string): void;
}) {
  const tabsId = useId();
  const [limit, setLimit] = useState(100);
  const path = `/api/jobs/companies?${new URLSearchParams({ filter, limit: String(limit), ...(search ? { search } : {}) })}`;
  useEffect(() => {
    listPath = path;
    return () => {
      listPath = '';
    };
  }, [path]);
  const data = usePageData<JobCompaniesView>(path);
  const view = useKept(data.data, filter);
  return (
    <div className="jobs-panel">
      <UnmatchedAccepts onAdded={(person) => onOpen(person.companyId)} />
      <AddPerson onAdded={(person) => onOpen(person.companyId)} />
      <div className="jobs-filters">
        <Tabs
          id={tabsId}
          panelId={`${tabsId}-list`}
          label="Company filter"
          size="compact"
          variant="underline"
          value={filter}
          items={jobCompanyFilters.map((value) => ({
            value,
            label: filterLabels[value],
            count: view?.counts[value],
          }))}
          onValueChange={(value) => {
            onFilter(value);
            setLimit(100);
          }}
        />
        <JobSearch
          label="Search companies"
          search={search}
          onSearch={(value) => {
            onSearch(value);
            setLimit(100);
          }}
        />
      </div>
      <div id={`${tabsId}-list`} role="tabpanel" aria-labelledby={`${tabsId}-${filter}`}>
        {view && <p className="jobs-meta jobs-invites">{invitesText(view.invites)}</p>}
        {data.error ? (
          <Notice>Could not load companies. {data.error}</Notice>
        ) : !view ? (
          <Loading label="Loading companies…" />
        ) : view.companies.length ? (
          <div className="saved-plan-list" aria-busy={!data.data}>
            {view.companies.map((company) => (
              <CompanyCard key={company.id} company={company} onOpen={onOpen} />
            ))}
            {view.companies.length < view.total && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!data.data}
                onClick={() => setLimit(limit + 100)}
              >
                Show more ({view.companies.length} of {view.total} shown)
              </Button>
            )}
          </div>
        ) : (
          <p className="muted">
            {search ? 'No company here matches your search.' : emptyText[filter]}
          </p>
        )}
      </div>
    </div>
  );
}

function DraftBox({
  person,
  languages,
  onChanged,
}: {
  person: JobPerson;
  languages: string[];
  onChanged(): void;
}) {
  const draft = person.draftInfo;
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const languageId = useId();
  const fieldsId = useId();
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try {
      await work();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const [typed, setTyped] = useState<Partial<Record<TypedField, string>>>({});
  const [lacking, setLacking] = useState<string[]>([]);
  const missing = draft?.state === 'missing' && !draft.text ? draft.missing : lacking;
  const wanted = missing.includes('template')
    ? []
    : typedFields.filter((field) => missing.includes(field.name));
  const remake = () =>
    run(async () => {
      const result = await api<{ person: JobPerson; missing: string[] }>(
        `/api/jobs/people/${person.id}/draft`,
        {
          method: 'POST',
          body: JSON.stringify({
            draftRevision: person.draftRevision,
            ...Object.fromEntries(
              wanted.flatMap(({ name, send }) => {
                const value = typed[name]?.trim();
                return value ? [[send, value]] : [];
              }),
            ),
          }),
        },
      );
      setLacking(result.missing);
      if (!result.missing.length) setTyped({});
    });
  const switchLanguage = (language: string) =>
    run(async () => {
      await api(`/api/jobs/people/${person.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ language, revision: person.revision }),
      });
    });
  const save = (text: string) =>
    run(async () => {
      await api(`/api/jobs/people/${person.id}/draft`, {
        method: 'PUT',
        body: JSON.stringify({ text, draftRevision: person.draftRevision }),
      });
      setEditing((now) => (now === text ? null : now));
    });
  const choices = [...new Set([...languages, ...(person.language ? [person.language] : [])])];
  return (
    <div className="jobs-draft">
      <div className="jobs-draft-head">
        <h4>Prepared message</h4>
        {draft && <span className="jobs-badge">{draftStateLabels[draft.state]}</span>}
        {draft?.language && <span className="jobs-meta">{languageName(draft.language)}</span>}
      </div>
      {editing !== null ? (
        <>
          <textarea
            className="input jobs-message"
            dir={textDirection(draft?.language ?? '')}
            value={editing}
            aria-label="Message"
            onChange={(event) => setEditing(event.target.value)}
          />
          <p className="field-hint">
            {'{greeting}'} becomes the greeting for the time of day when Nod shows the message.
          </p>
          <div className="jobs-actions">
            <Button size="sm" disabled={busy || !editing.trim()} onClick={() => void save(editing)}>
              {busy ? 'Saving…' : 'Save message'}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>
              Cancel
            </Button>
          </div>
        </>
      ) : draft?.text ? (
        <p className="jobs-draft-text" dir={textDirection(draft.language)}>
          {draft.text}
        </p>
      ) : (
        <p className="muted">
          {draft?.state === 'missing'
            ? missingText(draft.missing)
            : 'Nod puts the referral message here once it has prepared it.'}
        </p>
      )}
      {editing === null && wanted.length > 0 && (
        <form
          id={fieldsId}
          className="jobs-numbers"
          onSubmit={(event) => {
            event.preventDefault();
            void remake();
          }}
        >
          {wanted.map(({ name, label }) => (
            <Field key={name} label={label}>
              <Input
                dir="auto"
                maxLength={160}
                value={typed[name] ?? ''}
                onChange={(event) => setTyped({ ...typed, [name]: event.target.value })}
              />
            </Field>
          ))}
        </form>
      )}
      {draft?.note && editing === null && (
        <p className="jobs-meta" dir="auto">
          What Nod changed and why: {draft.note}
        </p>
      )}
      {draft?.reason && editing === null && <p className="jobs-meta">{draft.reason}</p>}
      {draft?.text && lacking.length > 0 && editing === null && (
        <p className="jobs-meta">{missingText(lacking)}</p>
      )}
      {editing === null && (
        <div className="jobs-actions">
          {draft?.text && (
            <Button
              size="sm"
              variant="secondary"
              onClick={async () => {
                try {
                  await copyContent(draft.text);
                  setCopied(true);
                } catch (cause) {
                  setError(`Could not copy the message. ${errorMessage(cause)}`);
                }
              }}
            >
              {copied ? 'Copied' : 'Copy'}
            </Button>
          )}
          {draft?.raw && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setEditing(draft.raw)}>
              Edit
            </Button>
          )}
          {wanted.length > 0 ? (
            <Button
              type="submit"
              form={fieldsId}
              size="sm"
              disabled={busy || wanted.some(({ name }) => !typed[name]?.trim())}
            >
              Make it
            </Button>
          ) : (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remake()}>
              {draft?.text ? 'Remake' : 'Make it'}
            </Button>
          )}
          {choices.length > 0 && (
            <label className="jobs-inline-field" htmlFor={languageId}>
              <span>Language</span>
              <select
                id={languageId}
                className="input"
                value={person.language}
                disabled={busy}
                onChange={(event) => void switchLanguage(event.target.value)}
              >
                <option value="">Automatic</option>
                {choices.map((tag) => (
                  <option key={tag} value={tag}>
                    {languageName(tag)}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}
      {draft?.state === 'edited' && editing === null && (
        <p className="field-hint">
          Remake, another position or a language switch replaces your edits.
        </p>
      )}
      {error && <Notice>{error}</Notice>}
    </div>
  );
}

const typedFields = [
  { name: 'first_name', send: 'name', label: 'Their name', need: 'their name' },
  { name: 'role', send: 'role', label: 'Role', need: 'a role' },
  {
    name: 'programme',
    send: 'programme',
    label: 'Job or programme',
    need: 'the job or programme',
  },
  { name: 'track', send: 'track', label: 'Track', need: 'a track' },
] as const;
type TypedField = (typeof typedFields)[number]['name'];
const profileFields: Record<string, string> = {
  my_name: 'your name',
  my_intro: 'your introduction',
};

function missingText(missing: string[]) {
  if (missing.includes('template'))
    return 'Save a message template on the Templates tab, then select Make it.';
  const profile = missing.flatMap((name) => profileFields[name] ?? []);
  const here = typedFields.filter((field) => missing.includes(field.name));
  return [
    ...(profile.length ? [`Add ${profile.join(' and ')} on the Profile tab.`] : []),
    ...(here.length
      ? [
          `Your template needs ${listed.format(here.map((field) => field.need))} for this person: fill ${here.length === 1 ? 'it' : 'them'} in here.`,
        ]
      : []),
    'Then select Make it.',
  ].join(' ');
}

function clearedBy(person: JobPerson, status: JobPersonStatus) {
  const later = laterStatuses(status);
  if (!later.includes(person.status)) return [];
  const dates = later.filter((name) => person.times[name]).map((name) => statusLabels[name]);
  const draft = person.draftInfo;
  const own = draft?.state === 'edited' && draft.editedBy !== 'nod';
  const followedUp = person.followUp?.state === 'done' || person.followUp?.state === 'dismissed';
  return [
    ...(dates.length
      ? [`the ${listed.format(dates)} ${dates.length === 1 ? 'date' : 'dates'}`]
      : []),
    ...(later.includes('asked') && followedUp ? ['the follow-up'] : []),
    ...(status === 'invited' && person.draft && !own ? ['the prepared message'] : []),
  ];
}

function PersonCard({
  person,
  openings,
  languages,
  onChanged,
}: {
  person: JobPerson;
  openings: JobOpeningOption[];
  languages: string[];
  onChanged(): void;
}) {
  const format = useDateFormat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const statusId = useId();
  const send = async (path: string, method: 'PATCH' | 'PUT' | 'DELETE', body?: unknown) => {
    setBusy(true);
    setError('');
    try {
      await api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
      onChanged();
    }
  };
  const [back, setBack] = useState<JobPersonStatus | null>(null);
  const move = (status: JobPersonStatus) =>
    send(`/api/jobs/people/${person.id}`, 'PATCH', { status, revision: person.revision });
  const pick = (status: JobPersonStatus) => {
    if (clearedBy(person, status).length) setBack(status);
    else void move(status);
  };
  const follow = (state: 'done' | 'dismissed') =>
    send(`/api/jobs/people/${person.id}/follow-up`, 'PUT', { state });
  const unasked = person.status === 'invited' || person.status === 'accepted';
  const hint = unasked ? openingHint(person) : '';
  return (
    <article className="saved-plan jobs-person">
      <div className="saved-plan-title">
        <h3 dir="auto">{person.name || person.profileKey}</h3>
        <span className="jobs-badge">{statusLabels[person.status]}</span>
      </div>
      {person.headline && (
        <p className="jobs-posting-place" dir="auto">
          {person.headline}
        </p>
      )}
      {person.statusAt && (
        <p className="jobs-meta">
          {statusLabels[person.status]}{' '}
          <time dateTime={person.statusAt}>{formatDateTime(person.statusAt, format)}</time>
          {!unasked && person.opening && ` · About ${person.opening.name}`}
        </p>
      )}
      <div className="jobs-actions jobs-person-actions">
        <Button
          size="sm"
          variant="secondary"
          render={<a href={person.profileUrl} target="_blank" rel="noopener noreferrer" />}
        >
          Open profile
        </Button>
        {person.messageUrl && (
          <Button
            size="sm"
            variant="secondary"
            render={<a href={person.messageUrl} target="_blank" rel="noopener noreferrer" />}
          >
            Message
          </Button>
        )}
        <label className="jobs-inline-field" htmlFor={statusId}>
          <span>Status</span>
          <select
            id={statusId}
            className="input"
            value={back ?? person.status}
            disabled={busy}
            onChange={(event) => pick(event.target.value as JobPersonStatus)}
          >
            {jobPersonStatuses.map((status) => (
              <option key={status} value={status}>
                {statusLabels[status]}
              </option>
            ))}
          </select>
        </label>
      </div>
      {unasked && (
        <OpeningSelect
          label="Ask them about"
          opening={person.opening}
          openings={openings}
          disabled={busy}
          onChoose={(opening) =>
            opening &&
            void send(`/api/jobs/people/${person.id}`, 'PATCH', {
              opening,
              revision: person.revision,
            })
          }
        />
      )}
      {hint && <p className="jobs-meta">{hint}</p>}
      {back && (
        <div className="jobs-actions jobs-status-back" role="alert">
          <span className="jobs-meta">
            Going back to {statusLabels[back]} clears {listed.format(clearedBy(person, back))}.
          </span>
          <Button
            size="sm"
            variant="destructive"
            disabled={busy}
            onClick={() => {
              setBack(null);
              void move(back);
            }}
          >
            Go back to {statusLabels[back]}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => setBack(null)}>
            Keep {statusLabels[person.status]}
          </Button>
        </div>
      )}
      {person.followUp && (
        <div className="jobs-follow-up">
          {person.followUp.state === 'due' && (
            <span className="jobs-badge jobs-badge-warning">Follow-up due</span>
          )}
          <span className="jobs-meta">
            {person.followUp.state === 'waiting'
              ? `Follow up on ${formatDateTime(person.followUp.at, format)} if ${person.status === 'replied' ? 'nothing happens by then' : "they haven't replied"}.`
              : person.followUp.state === 'due'
                ? `${person.status === 'replied' ? 'Nothing since they replied.' : 'No reply since you asked.'} Follow up on LinkedIn in your own words, or ask Nod for a draft in chat.`
                : `Follow-up ${person.followUp.state === 'done' ? 'done' : 'dismissed'} on ${formatDateTime(person.followUp.at, format)}.`}
          </span>
          {(person.followUp.state === 'due' || person.followUp.state === 'waiting') && (
            <div className="jobs-actions">
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void follow('done')}
              >
                Followed up
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => void follow('dismissed')}
              >
                Dismiss
              </Button>
            </div>
          )}
        </div>
      )}
      {(person.draftInfo || person.status === 'accepted') && (
        <DraftBox person={person} languages={languages} onChanged={onChanged} />
      )}
      <div className="jobs-actions">
        <DeleteButton
          confirm="Delete this person, their dates and message"
          disabled={busy}
          onDelete={() => void send(`/api/jobs/people/${person.id}`, 'DELETE')}
        />
      </div>
      {error && <Notice>{error}</Notice>}
    </article>
  );
}

function MergeCompany({
  company,
  busy,
  onMerge,
}: {
  company: JobCompany;
  busy: boolean;
  onMerge(from: string): void;
}) {
  const [open, setOpen] = useState(false);
  return open ? (
    <MergeForm company={company} busy={busy} onMerge={onMerge} onClose={() => setOpen(false)} />
  ) : (
    <Button size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(true)}>
      Merge
    </Button>
  );
}

function MergeForm({
  company,
  busy,
  onMerge,
  onClose,
}: {
  company: JobCompany;
  busy: boolean;
  onMerge(from: string): void;
  onClose(): void;
}) {
  const [from, setFrom] = useState('');
  const known = usePageData<JobCompanyName[]>(companyNames);
  const others = (known.data ?? []).filter((entry) => entry.id !== company.id);
  const other = others.find((entry) => entry.id === from);
  return (
    <div className="jobs-merge">
      <Field
        label="The same company, saved under another name"
        hint="Its people and postings move here, and its name is kept as another name of this one. This can’t be undone."
      >
        <select
          className="input"
          aria-label="The same company, saved under another name"
          value={from}
          onChange={(event) => setFrom(event.target.value)}
        >
          <option value="">Choose a company</option>
          {others.map((entry) => (
            <option key={entry.id} value={entry.id}>
              {entry.name}
            </option>
          ))}
        </select>
      </Field>
      <div className="jobs-actions">
        <Button
          size="sm"
          variant="destructive"
          disabled={busy || !other}
          onClick={() => onMerge(from)}
        >
          {other ? `Merge ${other.name} into ${company.name}` : 'Merge'}
        </Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

function noLuckText(
  company: JobCompany,
  limits: Limits,
  automation: JobAutomation | null,
  format: ReturnType<typeof useDateFormat>,
) {
  const since = company.noLuck.since ? formatDateTime(company.noLuck.since, format) : '';
  const rule = `everyone you invited there had their chance and nobody helped: no accept within ${plural(limits.noAcceptDays, 'day')}, or no reply within ${plural(limits.noReplyDays, 'day')} of being asked`;
  const applies = company.applyChat
    ? ''
    : automaticText(
        automation,
        plural(limits.apply.daily, 'company', 'companies'),
        company.openPostings > 0,
      );
  if (company.noLuck.choice === 'no_luck')
    return `You marked it no luck${since ? ` on ${since}` : ''}. Nod opens one chat to apply on the company's own careers site.`;
  if (company.noLuck.choice === 'keep_trying')
    return "You're keeping this company open, so Nod doesn't count it as no luck or apply there.";
  if (company.noLuck.value)
    return `Nod counts it as no luck${since ? ` since ${since}` : ''}: ${rule}. ${applies}`;
  return `Nod counts a company as no luck when ${rule}, unless someone referred you. While you invited fewer than ${limits.waves.max}, it waits ${plural(limits.noAcceptDays, 'more day')} for you to invite others. ${applies}`;
}

const progressLabels = { working: 'working', needs_you: 'needs you', done: 'done' } as const;

function applyChatText(chat: JobCompany['applyChat']) {
  if (!chat) return '';
  const who = chat.by === 'rule' ? 'started automatically' : 'ticked';
  if (chat.state === 'starting') return `Apply chat: ${who} · opening`;
  if (chat.state === 'lost') return `Apply chat: ${who} · no longer there`;
  return `Apply chat: ${who} · ${progressLabels[chat.progress ?? 'working']}`;
}

function CompanyDetail({ id, onBack }: { id: string; onBack(): void }) {
  const format = useDateFormat();
  const path = `/api/jobs/companies/${id}`;
  useEffect(() => {
    companyPath = path;
    return () => {
      companyPath = '';
    };
  }, [path]);
  const data = usePageData<JobCompanyView>(path);
  const templates = usePageData<JobTemplatesView>('/api/jobs/templates');
  const automation = usePageData<JobAutomation>(automationPath);
  const languages = templates.data?.examples
    ? []
    : (templates.data?.templates.map((entry) => entry.language) ?? []);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const refresh = () => {
    void data.refresh();
    if (listPath) void pageDataCache.refresh(listPath, true);
  };
  const choose = async (noLuck: boolean | null) => {
    setBusy(true);
    setMessage(null);
    try {
      const result = await api<JobNoLuckResult>(`${path}/no-luck`, {
        method: 'PUT',
        body: JSON.stringify(
          noLuck === true ? { noLuck } : { noLuck, revision: data.data?.revision ?? 0 },
        ),
      });
      data.update(() => result.company);
      if (result.apply?.state === 'started')
        setMessage({ kind: 'info', text: 'Nod opened a chat to apply to this company.' });
      else if (result.apply?.state === 'needs_you')
        setMessage({
          kind: 'info',
          text: 'The apply chat for this company is waiting for your answer, so your tick wasn’t sent there. Answer the question in that chat first.',
        });
      else if (result.apply?.state === 'resumed')
        setMessage({
          kind: 'info',
          text: 'Nod passed your tick to the apply chat it had for this company, and goes on there.',
        });
      else if (result.apply?.state === 'failed')
        setMessage({
          kind: 'error',
          text: `The company is marked no luck, but its apply chat didn't start: ${result.apply.error}`,
        });
    } catch (cause) {
      setMessage({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const choosePosition = async (opening: JobOpeningChoice | null) => {
    setBusy(true);
    setMessage(null);
    try {
      const changed = await api<JobCompanyView>(`${path}/opening`, {
        method: 'PUT',
        body: JSON.stringify({ opening }),
      });
      data.update(() => changed);
    } catch (cause) {
      setMessage({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const remove = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await api(path, { method: 'DELETE' });
      replaceNavigation(jobsPath('companies'));
    } catch (cause) {
      setMessage({ kind: 'error', text: errorMessage(cause) });
      setBusy(false);
    }
  };
  const merge = async (from: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const merged = await post<JobCompanyView>(`${path}/merge`, { from });
      data.update(() => merged);
      setMessage({ kind: 'success', text: 'Merged. Everything is on this page now.' });
    } catch (cause) {
      setMessage({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const apart = async (name: string) => {
    setBusy(true);
    setMessage(null);
    try {
      const changed = await post<JobCompanyView>(`${path}/apart`, { name });
      data.update(() => changed);
      setMessage({
        kind: 'success',
        text: `Nod keeps ${name} apart from now on. The people and postings already here stay.`,
      });
    } catch (cause) {
      setMessage({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const back = (
    <div>
      <Button size="sm" variant="ghost" onClick={onBack}>
        <ArrowLeft size={16} aria-hidden="true" />
        Companies
      </Button>
    </div>
  );
  const problem = data.error && <Notice>Could not load this company. {data.error}</Notice>;
  if (!data.data)
    return (
      <div className="jobs-panel">
        {back}
        {problem || <Loading label="Loading company…" />}
      </div>
    );
  const company = data.data;
  const ticked = company.noLuck.choice === 'no_luck';
  const applications = company.postings.filter((posting) => posting.status === 'applied').length;
  const chat = company.applyChat;
  return (
    <div className="jobs-panel">
      {back}
      {problem}
      <section className="saved-plan jobs-company-head" aria-labelledby={`${id}-title`}>
        <div className="saved-plan-title">
          <h2 id={`${id}-title`} dir="auto">
            {company.name}
          </h2>
          <NoLuckBadge company={company} />
          <ReplyBadges company={company} />
        </div>
        {company.aliases.map((name) => (
          <div key={name} className="jobs-actions jobs-alias">
            <span className="jobs-meta" dir="auto">
              Also saved as {name}
            </span>
            <DeleteButton
              label="Not the same"
              confirm={`Keep ${name} apart from now on`}
              disabled={busy}
              onDelete={() => void apart(name)}
            />
          </div>
        ))}
        {company.outcome && (
          <p className="jobs-meta">
            Its last email, on {formatDateTime(company.outcome.at, format)}, was{' '}
            {outcomeWords[company.outcome.label]}. Read it in your mail app.
          </p>
        )}
        <p className="jobs-meta">
          {postingsText(company)} · {peopleText(company.counts)}
          {company.careersUrl && /^https?:\/\//i.test(company.careersUrl) && (
            <>
              {' · '}
              <a href={company.careersUrl} target="_blank" rel="noopener noreferrer">
                Careers page
              </a>
            </>
          )}
          {company.linkedinUrl && (
            <>
              {' · '}
              <a href={company.linkedinUrl} target="_blank" rel="noopener noreferrer">
                LinkedIn page
              </a>
            </>
          )}
          {' · '}
          <a href={company.peopleLink.url} target="_blank" rel="noopener noreferrer">
            {company.peopleLink.page ? 'People on LinkedIn' : 'Find it on LinkedIn'}
          </a>
        </p>
        {!company.noLuck.value && <p className="jobs-meta">{waveText(company.waves, format)}</p>}
        <p className="jobs-meta">{invitesText(company.waves)}</p>
        <OpeningSelect
          label="Invite people here for"
          opening={company.opening}
          openings={company.openings}
          automatic
          disabled={busy}
          onChoose={(opening) => void choosePosition(opening)}
        />
        <label className="jobs-tick">
          <Checkbox
            checked={ticked}
            disabled={busy}
            onCheckedChange={(checked) => void choose(checked)}
          />
          <span>No luck, apply here</span>
        </label>
        <p className="jobs-meta">{noLuckText(company, company.limits, automation.data, format)}</p>
        {chat && <p className="jobs-meta">{applyChatText(chat)}</p>}
        <div className="jobs-actions">
          {chat?.state === 'open' && (
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                window.dispatchEvent(
                  new CustomEvent('nod:open-chat', { detail: { taskId: chat.id } }),
                )
              }
            >
              Open the apply chat
            </Button>
          )}
          {ticked && (!chat || chat.state === 'lost') && (
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void choose(true)}>
              Start the apply chat
            </Button>
          )}
          {company.noLuck.choice === 'auto' && company.noLuck.value && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void choose(false)}>
              Keep trying
            </Button>
          )}
          {company.noLuck.choice !== 'auto' && (
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void choose(null)}>
              Let Nod decide
            </Button>
          )}
          <MergeCompany
            key={company.revision}
            company={company}
            busy={busy}
            onMerge={(from) => void merge(from)}
          />
          <DeleteButton
            confirm={`Delete ${company.name}, its ${plural(company.people.length, 'person', 'people')} and all its postings${applications ? `, with the record of ${plural(applications, 'application')}` : ''}`}
            disabled={busy}
            onDelete={() => void remove()}
          />
        </div>
        {message && <Notice kind={message.kind}>{message.text}</Notice>}
      </section>
      <section className="jobs-company-section" aria-labelledby={`${id}-people`}>
        <h2 id={`${id}-people`}>People</h2>
        <AddPerson company={company} onAdded={refresh} />
        {company.people.length ? (
          <div className="saved-plan-list">
            {company.people.map((person) => (
              <PersonCard
                key={person.id}
                person={person}
                openings={company.openings}
                languages={languages}
                onChanged={refresh}
              />
            ))}
          </div>
        ) : (
          <p className="muted">
            Nobody here yet. When you invite someone at this company on LinkedIn, add them here,
            tell Nod in chat or Telegram, or share their profile with "Sent".
          </p>
        )}
      </section>
      <section className="jobs-company-section" aria-labelledby={`${id}-postings`}>
        <h2 id={`${id}-postings`}>Postings</h2>
        {company.postings.length ? (
          <div className="saved-plan-list">
            {company.postings.map((posting) => (
              <PostingCard key={posting.id} posting={posting} people={false} onChanged={refresh} />
            ))}
          </div>
        ) : (
          <p className="muted">No postings from this company yet.</p>
        )}
      </section>
    </div>
  );
}

export function Companies({ open }: { open: string | null }) {
  const [filter, setFilter] = useState<JobCompanyFilter>('all');
  const [search, setSearch] = useState('');
  return open ? (
    <CompanyDetail key={open} id={open} onBack={() => openJobs('companies')} />
  ) : (
    <CompanyList
      filter={filter}
      search={search}
      onFilter={setFilter}
      onSearch={setSearch}
      onOpen={(id) => openJobs('companies', id)}
    />
  );
}
