import { useEffect, useId, useState } from 'react';
import type {
  JobPosting,
  JobPostingStatus,
  JobPostingsView,
  JobSourceKind,
  JobSourcesView,
  JobSwitch,
} from '../../shared/job-postings';
import { Tabs } from '../ui/tabs';
import { Switch } from '../ui/check-controls';
import { Button, Field, Input, Loading, Notice } from '../ui/ui';
import { usePageData } from '../hooks/use-page-data';
import { api, errorMessage, post } from '../lib/api';
import { formatDateTime, useDateFormat } from '../lib/date-format';
import { openWork } from '../lib/open-work';
import { pageDataCache } from '../lib/page-data-cache';
import { DeleteButton, JobSearch, useKept } from './jobs-list';
import { JobMail, refreshJobMail } from './jobs-mail';

type StatusFilter = JobPostingStatus | 'all';

const sourcesPath = '/api/jobs/sources';
let postingsPath = '';

export function refreshPostings() {
  void pageDataCache.refresh(sourcesPath, true);
  if (postingsPath) void pageDataCache.refresh(postingsPath, true);
  refreshJobMail();
}

const statusLabels: Record<StatusFilter, string> = {
  new: 'New',
  shortlisted: 'Shortlisted',
  skipped: 'Skipped',
  applied: 'Applied',
  all: 'All',
};
const sourceLabels: Record<JobSourceKind, string> = {
  'career-ops': 'Scans',
  telegram: 'Telegram',
  email: 'Alert emails',
  web: 'Web',
};
const switchLabels: Record<JobSwitch, { label: string; hint: string }> = {
  scan: {
    label: 'Company career sites and job boards',
    hint: 'career-ops reads the companies you follow and the boards below through their public APIs.',
  },
  'scan:full': {
    label: 'Weekly sweep of Greenhouse, Lever and Ashby',
    hint: 'Reads every company those services list publicly, once a week. It takes a while.',
  },
  map: {
    label: 'The career-ops Map',
    hint: 'A shared list of over 2 million jobs from employers’ own job boards. Nod asks it for new jobs open to people in your country. It sends career-ops your target roles and country, never your CV or name.',
  },
  email: {
    label: 'Job-alert emails',
    hint: 'Nod reads recent job alerts in the Gmail account chosen under Job mail, or in your only connected one. It never opens their links to import them.',
  },
};

const send = <T,>(path: string, method: string, body?: unknown) =>
  api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const safeLink = (url: string) => /^https?:\/\//i.test(url);

function sourceText(source: JobPosting['sources'][number]) {
  if (source.kind === 'telegram') return `Telegram @${source.detail}`;
  return source.detail
    ? `${sourceLabels[source.kind]} · ${source.detail}`
    : sourceLabels[source.kind];
}

export function PostingCard({
  posting,
  people = true,
  onChanged,
}: {
  posting: JobPosting;
  people?: boolean;
  onChanged(): void;
}) {
  const format = useDateFormat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const change = async (method: 'PATCH' | 'DELETE', body?: unknown) => {
    setBusy(true);
    setError('');
    try {
      await send(`/api/jobs/postings/${posting.id}`, method, body);
      onChanged();
    } catch (cause) {
      setError(errorMessage(cause));
      onChanged();
    } finally {
      setBusy(false);
    }
  };
  const move = (status: JobPostingStatus) =>
    change('PATCH', { status, revision: posting.revision });
  const inviteFor = () => {
    if (posting.companyId)
      send(`/api/jobs/companies/${posting.companyId}/opening`, 'PUT', {
        opening: { postingId: posting.id },
        newOnly: true,
      }).catch((cause: unknown) => setError(errorMessage(cause)));
  };
  const place = [posting.company, posting.location].filter(Boolean).join(' · ');
  const programme = [posting.programme, posting.track].filter(Boolean).join(' · ');
  const note = posting.summary || posting.excerpt;
  const applied = posting.status === 'applied';
  const chat = posting.applyChatId;
  return (
    <article className="saved-plan jobs-posting">
      <div className="saved-plan-title">
        <h2 dir="auto">
          {safeLink(posting.url) ? (
            <a href={posting.url} target="_blank" rel="noopener noreferrer">
              {posting.title}
            </a>
          ) : (
            posting.title
          )}
        </h2>
        {posting.score !== null && (
          <span
            className={`jobs-badge${posting.scoreKind === 'full' ? ' jobs-badge-main' : ''}`}
            title={
              posting.scoreKind === 'full'
                ? 'Nod read the whole job'
                : 'Nod only had a quick look at this job, so read it before you invite people'
            }
          >
            {posting.score.toFixed(1)}
            {posting.scoreKind === 'full' ? '' : ' · quick look'}
          </span>
        )}
        {posting.closed && (
          <span
            className="jobs-badge jobs-badge-warning"
            title="It's no longer in the company's hiring system"
          >
            Closed
          </span>
        )}
        {posting.status !== 'new' && (
          <span className="jobs-badge">{statusLabels[posting.status]}</span>
        )}
      </div>
      {place && (
        <p className="jobs-posting-place" dir="auto">
          {place}
        </p>
      )}
      {programme && (
        <p className="jobs-meta" dir="auto">
          {programme}
        </p>
      )}
      {note && (
        <p className={posting.summary ? 'jobs-posting-note' : 'jobs-posting-note muted'} dir="auto">
          {note}
        </p>
      )}
      <p className="jobs-meta">
        {posting.sources.map(sourceText).join(', ')}
        {' · Found '}
        <time dateTime={posting.firstSeenAt}>{formatDateTime(posting.firstSeenAt, format)}</time>
        {posting.postedAt && (
          <>
            {' · Posted '}
            <time dateTime={posting.postedAt}>{formatDateTime(posting.postedAt, format)}</time>
          </>
        )}
      </p>
      {(applied || posting.tailoredCv) && (
        <p className="jobs-meta">
          {applied &&
            (posting.appliedAt ? (
              <>
                {'Applied on '}
                <time dateTime={posting.appliedAt}>
                  {formatDateTime(posting.appliedAt, format)}
                </time>
              </>
            ) : (
              'Applied'
            ))}
          {applied && posting.applicationRef && (
            <>
              {' · Reference '}
              <span dir="auto">{posting.applicationRef}</span>
            </>
          )}
          {posting.tailoredCv && (
            <>
              {applied ? ' · ' : ''}
              <a href={posting.tailoredCv.url} target="_blank" rel="noreferrer">
                {applied ? 'Tailored CV' : 'Tailored CV, not sent yet'}
              </a>
            </>
          )}
        </p>
      )}
      <div className="jobs-actions">
        {chat && (
          <Button size="sm" variant="secondary" onClick={() => openWork('task', chat)}>
            Apply task
          </Button>
        )}
        {people && posting.peopleLink && (
          <Button
            size="sm"
            variant="secondary"
            title="The people you invite there from now on are asked about this job"
            onClick={inviteFor}
            onAuxClick={(event) => event.button === 1 && inviteFor()}
            render={<a href={posting.peopleLink.url} target="_blank" rel="noopener noreferrer" />}
          >
            {posting.peopleLink.page ? 'People on LinkedIn' : 'Find the company on LinkedIn'}
          </Button>
        )}
        {posting.status !== 'shortlisted' && !applied && (
          <Button
            size="sm"
            variant="secondary"
            disabled={busy}
            onClick={() => void move('shortlisted')}
          >
            Shortlist
          </Button>
        )}
        {posting.status !== 'skipped' && !applied && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void move('skipped')}>
            Skip
          </Button>
        )}
        {!applied && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void move('applied')}>
            I applied
          </Button>
        )}
        {posting.status !== 'new' && (
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void move('new')}>
            Back to new
          </Button>
        )}
        <DeleteButton
          confirm={
            applied
              ? `Delete this posting and the record of your application${posting.appliedAt ? ` on ${formatDateTime(posting.appliedAt, format)}` : ''}`
              : 'Delete this posting; scans won’t bring it back'
          }
          disabled={busy}
          onDelete={() => void change('DELETE')}
        />
      </div>
      {error && <Notice>{error}</Notice>}
    </article>
  );
}

const lookRequest =
  'Look for new jobs now: read my job sources that are on, import what is new, give each new posting a short check, fully score the five best, and tell me here which ones are worth a look.';

export function Postings({ radar, onAsk }: { radar: boolean; onAsk(text: string): void }) {
  const tabsId = useId();
  const [status, setStatus] = useState<StatusFilter>('new');
  const [minScore, setMinScore] = useState('');
  const [source, setSource] = useState<JobSourceKind | ''>('');
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(100);
  const filtered = Boolean(minScore || source || search);
  const query = new URLSearchParams({ status, limit: String(limit) });
  if (minScore) query.set('minScore', minScore);
  if (source) query.set('source', source);
  if (search) query.set('search', search);
  const path = `/api/jobs/postings?${query}`;
  useEffect(() => {
    postingsPath = path;
    return () => {
      postingsPath = '';
    };
  }, [path]);
  const data = usePageData<JobPostingsView>(path);
  const view = useKept(data.data, status);
  const counts = view?.counts;
  const total = counts ? Object.values(counts).reduce((sum, count) => sum + count, 0) : undefined;
  return (
    <div className="jobs-panel">
      <div className="jobs-toolbar">
        <p>Each job once, best score first.</p>
        <Button size="sm" onClick={() => onAsk(lookRequest)}>
          Look for jobs now
        </Button>
      </div>
      <div className="jobs-filters">
        <Tabs
          id={tabsId}
          panelId={`${tabsId}-list`}
          label="Posting status"
          size="compact"
          variant="underline"
          value={status}
          items={(['new', 'shortlisted', 'applied', 'skipped', 'all'] as const).map((value) => ({
            value,
            label: statusLabels[value],
            count: value === 'all' ? total : counts?.[value],
          }))}
          onValueChange={(value) => {
            setStatus(value);
            setLimit(100);
          }}
        />
        <JobSearch
          label="Search title, company or place"
          search={search}
          onSearch={(value) => {
            setSearch(value);
            setLimit(100);
          }}
        />
        <div className="jobs-numbers">
          <Field label="Score">
            <select
              className="input"
              aria-label="Score"
              value={minScore}
              onChange={(event) => {
                setMinScore(event.target.value);
                setLimit(100);
              }}
            >
              <option value="">Any score</option>
              <option value="3">3 or more</option>
              <option value="4">4 or more</option>
            </select>
          </Field>
          <Field label="Source">
            <select
              className="input"
              aria-label="Source"
              value={source}
              onChange={(event) => {
                setSource(event.target.value as JobSourceKind | '');
                setLimit(100);
              }}
            >
              <option value="">Every source</option>
              {(Object.keys(sourceLabels) as JobSourceKind[]).map((kind) => (
                <option key={kind} value={kind}>
                  {sourceLabels[kind]}
                </option>
              ))}
            </select>
          </Field>
        </div>
      </div>
      <div id={`${tabsId}-list`} role="tabpanel" aria-labelledby={`${tabsId}-${status}`}>
        {data.error ? (
          <Notice>Could not load postings. {data.error}</Notice>
        ) : !view ? (
          <Loading label="Loading postings…" />
        ) : view.postings.length ? (
          <div className="saved-plan-list" aria-busy={!data.data}>
            {view.postings.map((posting) => (
              <PostingCard key={posting.id} posting={posting} onChanged={refreshPostings} />
            ))}
            {view.postings.length < view.total && (
              <Button
                size="sm"
                variant="ghost"
                disabled={!data.data}
                onClick={() => setLimit(limit + 100)}
              >
                Show more ({view.postings.length} of {view.total} shown)
              </Button>
            )}
          </div>
        ) : (
          <div className="jobs-empty">
            <p className="muted">
              {filtered
                ? `No ${status === 'all' ? '' : `${statusLabels[status].toLowerCase()} `}postings match your search and filters.`
                : status === 'new'
                  ? `No new postings.${radar ? ' The Job radar adds new ones each time it runs.' : ''}`
                  : 'No postings here.'}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

function SourceRow({
  name,
  href,
  detail,
  enabled,
  busy,
  onEnabled,
  onRemove,
}: {
  name: string;
  href: string;
  detail: string;
  enabled: boolean;
  busy: boolean;
  onEnabled(enabled: boolean): void;
  onRemove(): void;
}) {
  const [removing, setRemoving] = useState(false);
  return (
    <li>
      <div className="jobs-source-name">
        <a href={href} target="_blank" rel="noopener noreferrer" dir="auto">
          {name}
        </a>
        <span className="jobs-meta">{detail}</span>
      </div>
      <div className="jobs-actions">
        <Switch
          checked={enabled}
          aria-label={`Read ${name}`}
          disabled={busy}
          onCheckedChange={onEnabled}
        />
        {removing ? (
          <>
            <Button size="sm" variant="destructive" disabled={busy} onClick={onRemove}>
              Remove
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setRemoving(false)}>
              Keep
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={() => setRemoving(true)}>
            Remove
          </Button>
        )}
      </div>
    </li>
  );
}

export function Sources({ onAsk }: { onAsk(text: string): void }) {
  const format = useDateFormat();
  const data = usePageData<JobSourcesView>(sourcesPath);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [page, setPage] = useState({ url: '', company: '' });
  const act = async (key: string, run: () => Promise<unknown>) => {
    setBusy(key);
    setError('');
    try {
      await run();
      await pageDataCache.refresh(sourcesPath, true);
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      void pageDataCache.refresh(sourcesPath, true);
      return false;
    } finally {
      setBusy('');
    }
  };
  if (data.error) return <Notice>Could not load your job sources. {data.error}</Notice>;
  if (!data.data) return <Loading label="Loading sources…" />;
  const view = data.data;
  return (
    <div className="jobs-panel">
      <p className="muted">
        Nod reads the sources that are on during each Job radar run, or when you ask it to look for
        jobs.
      </p>
      {error && <Notice>{error}</Notice>}
      <section className="saved-plan jobs-sources" aria-labelledby="jobs-channels-title">
        <h2 id="jobs-channels-title">Telegram channels</h2>
        <p className="jobs-meta">
          Public channels only. Nod reads their web preview at t.me/s, without signing in. Add one
          by its name, @name or t.me link.
        </p>
        {view.channels.length ? (
          <ul className="jobs-source-list" role="list">
            {view.channels.map((channel) => (
              <SourceRow
                key={channel.name}
                name={`@${channel.name}`}
                href={`https://t.me/s/${channel.name}`}
                detail={
                  channel.lastError
                    ? `Last read failed: ${channel.lastError}`
                    : channel.lastReadAt
                      ? `Read ${formatDateTime(channel.lastReadAt, format)}`
                      : 'Not read yet'
                }
                enabled={channel.enabled}
                busy={Boolean(busy)}
                onEnabled={(enabled) =>
                  void act(channel.name, () =>
                    send(`${sourcesPath}/telegram/${channel.name}`, 'PATCH', {
                      enabled,
                      revision: channel.revision,
                    }),
                  )
                }
                onRemove={() =>
                  void act(channel.name, () =>
                    send(`${sourcesPath}/telegram/${channel.name}`, 'DELETE'),
                  )
                }
              />
            ))}
          </ul>
        ) : (
          <p className="muted">No channels yet. Nod suggests some when it sets up your search.</p>
        )}
        <form
          className="jobs-add-channel"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await act('add', () => post(`${sourcesPath}/telegram`, { name }))) setName('');
          }}
        >
          <Field label="Add a channel">
            <Input
              value={name}
              maxLength={200}
              placeholder="@example_jobs"
              onChange={(event) => setName(event.target.value)}
            />
          </Field>
          <Button type="submit" size="sm" disabled={!name.trim() || Boolean(busy)}>
            {busy === 'add' ? 'Adding…' : 'Add'}
          </Button>
        </form>
      </section>
      <section className="saved-plan jobs-sources" aria-labelledby="jobs-pages-title">
        <h2 id="jobs-pages-title">Careers pages</h2>
        <p className="jobs-meta">
          {view.switches.some((entry) => entry.key === 'scan' && entry.enabled)
            ? "Nod reads these pages each time it looks for jobs, with the career sites and boards below. Add a company's careers page, or a job board's search results, by its link."
            : `Nod doesn't read these pages while "${switchLabels.scan.label}" is off below.`}
        </p>
        {view.pages.length ? (
          <ul className="jobs-source-list" role="list">
            {view.pages.map((entry) => (
              <SourceRow
                key={entry.id}
                name={entry.company}
                href={entry.url}
                detail={entry.url.replace(/^https?:\/\/(?:www\.)?/, '')}
                enabled={entry.enabled}
                busy={Boolean(busy)}
                onEnabled={(enabled) =>
                  void act(entry.id, () =>
                    send(`${sourcesPath}/pages/${entry.id}`, 'PATCH', {
                      enabled,
                      revision: entry.revision,
                    }),
                  )
                }
                onRemove={() =>
                  void act(entry.id, () => send(`${sourcesPath}/pages/${entry.id}`, 'DELETE'))
                }
              />
            ))}
          </ul>
        ) : (
          <p className="muted">No careers pages yet.</p>
        )}
        <form
          className="jobs-add-channel"
          onSubmit={async (event) => {
            event.preventDefault();
            if (await act('add-page', () => post(`${sourcesPath}/pages`, page)))
              setPage({ url: '', company: '' });
          }}
        >
          <Field label="Add a careers page">
            <Input
              value={page.url}
              maxLength={2048}
              placeholder="https://example.com/careers"
              onChange={(event) => setPage({ ...page, url: event.target.value })}
            />
          </Field>
          <Field label="Company">
            <Input
              dir="auto"
              value={page.company}
              maxLength={160}
              placeholder="Nod takes it from the address"
              onChange={(event) => setPage({ ...page, company: event.target.value })}
            />
          </Field>
          <Button type="submit" size="sm" disabled={!page.url.trim() || Boolean(busy)}>
            {busy === 'add-page' ? 'Adding…' : 'Add'}
          </Button>
        </form>
      </section>
      <section className="saved-plan jobs-sources" aria-labelledby="jobs-scanners-title">
        <h2 id="jobs-scanners-title">Scanners</h2>
        <ul className="jobs-source-list" role="list">
          {view.switches.map((entry) => (
            <li key={entry.key}>
              <div className="jobs-source-name">
                <span>{switchLabels[entry.key].label}</span>
                <span className="jobs-meta">
                  {switchLabels[entry.key].hint}
                  {entry.key === 'scan' &&
                    (view.hasRoles
                      ? ` Boards: ${view.boards.join(', ') || 'none'}. Companies you follow: ${view.companies}.`
                      : view.companies
                        ? ` Companies you follow: ${view.companies}. The boards join once your profile has a target role.`
                        : ' It starts once your profile has target roles.')}
                  {entry.key === 'scan:full' &&
                    entry.lastRunAt &&
                    ` Last sweep: ${formatDateTime(entry.lastRunAt, format)}.`}
                </span>
              </div>
              <Switch
                checked={entry.enabled}
                aria-label={switchLabels[entry.key].label}
                disabled={Boolean(busy)}
                onCheckedChange={(enabled) =>
                  void act(entry.key, () =>
                    send(`${sourcesPath}/switches/${encodeURIComponent(entry.key)}`, 'PUT', {
                      enabled,
                      revision: entry.revision,
                    }),
                  )
                }
              />
            </li>
          ))}
        </ul>
      </section>
      <JobMail onAsk={onAsk} />
    </div>
  );
}
