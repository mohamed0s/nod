import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { Artifact } from '../../shared/contracts';
import type { JobMailView } from '../../shared/job-mail';
import {
  brokenPlaceholders,
  jobNumbers,
  jobPlaceholders,
  numberNeeded,
  unknownPlaceholders,
  type JobCv,
  type JobNumber,
  type JobProfile,
  type JobProfileView,
  type JobRevision,
  type JobSetup,
  type JobTemplate,
  type JobTemplatesView,
} from '../../shared/jobs';
import { CircleCheck, Circle } from '../ui/icons';
import { Tabs } from '../ui/tabs';
import { Button, Field, Input, Loading, Notice } from '../ui/ui';
import { usePageData } from '../hooks/use-page-data';
import { api, errorMessage, post } from '../lib/api';
import { subscribeAppEvents } from '../lib/app-events';
import { navigate } from '../lib/navigation';
import { pageDataCache } from '../lib/page-data-cache';
import { formatDateTime, useDateFormat } from '../lib/date-format';
import { Automation, needsText, refreshAutomation } from './jobs-automation';
import { Companies, refreshCompanies } from './jobs-companies';
import { languageOptions, languageSelect, textDirection } from './jobs-language';
import { Helper, helperPath } from './jobs-helper';
import { fromForm, toForm, type ProfileForm } from './jobs-profile-form';
import { mailPath, MailSetup } from './jobs-mail';
import { Postings, refreshPostings, Sources } from './jobs-postings';
import { openJobs, useJobsAddress, type JobView } from './jobs-address';
import { UnsavedJobs, useUnsaved, useUnsavedJobs } from './jobs-unsaved';
import './jobs.css';

type Message = { kind: 'info' | 'success' | 'error'; text: string } | null;

type SetupItem = JobSetup['items'][number];
const setupViews: Partial<Record<SetupItem['key'], { view: JobView; label: string }>> = {
  cv: { view: 'cvs', label: 'CVs' },
  profile: { view: 'profile', label: 'Profile' },
  templates: { view: 'templates', label: 'Templates' },
};
const radarRequest =
  'Set up the Job radar schedule: every morning at 7:30, look for new jobs in my sources that are on, check and score them, and send me one short message with the ones worth a look and anything else in my job search that needs me.';

function setupText(item: SetupItem) {
  if (item.key === 'profile')
    return item.done ? 'Profile ready' : `Finish your profile: add ${needsText(item.missing)}.`;
  if (item.key === 'cv')
    return item.done ? 'CV added' : 'Add your CV. Nod converts it and drafts your profile.';
  if (item.key === 'radar')
    return item.done
      ? 'Job radar is on'
      : item.paused
        ? 'Your Job radar is paused, so no new jobs arrive by themselves.'
        : 'Let Nod look for new jobs every morning and send you the ones worth a look.';
  if (item.key === 'mail')
    return item.done
      ? 'Job mail is on'
      : 'Let Nod notice accepts and replies in your job mail. This is the main way it sees them.';
  return item.done ? 'Message templates saved' : 'Save your message templates.';
}

const send = <T,>(path: string, method: string, body?: unknown) =>
  api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

const jobPaths = [
  '/api/jobs/setup',
  '/api/jobs/cvs',
  '/api/jobs/profile',
  '/api/jobs/templates',
  helperPath,
];
const refreshAll = () => {
  for (const path of jobPaths) void pageDataCache.refresh(path, true);
  refreshPostings();
  refreshCompanies();
  refreshAutomation();
};

const placeholderLabels: Record<(typeof jobPlaceholders)[number], string> = {
  greeting: 'Greeting',
  first_name: 'First name',
  company: 'Company',
  programme: 'Programme',
  track: 'Track',
  role: 'Role',
  my_name: 'My name',
  my_intro: 'My intro',
};

const greetingFields = [
  { key: 'morning', label: 'Morning greeting' },
  { key: 'afternoon', label: 'Afternoon greeting' },
  { key: 'evening', label: 'Evening greeting' },
  { key: 'default', label: 'Any time' },
] as const;

function Checklist({
  setup,
  view,
  onAsk,
}: {
  setup: JobSetup;
  view: JobView;
  onAsk(text: string): void;
}) {
  const mail = usePageData<JobMailView>(mailPath);
  const [mailOpen, setMailOpen] = useState(false);
  if (setup.items.every((item) => item.done)) return null;
  return (
    <section className="jobs-checklist" aria-labelledby="jobs-checklist-title">
      <h2 id="jobs-checklist-title">Get started</h2>
      <ul>
        {setup.items.map((item) => {
          const target = setupViews[item.key];
          return (
            <li key={item.key} data-done={item.done}>
              {item.done ? (
                <CircleCheck size={16} aria-label="Done" />
              ) : (
                <Circle size={16} aria-label="To do" />
              )}
              <span>{setupText(item)}</span>
              {target && !item.done && view !== target.view && (
                <Button size="sm" variant="ghost" onClick={() => openJobs(target.view)}>
                  Open {target.label}
                </Button>
              )}
              {item.key === 'radar' && !item.done && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => (item.paused ? navigate('/tasks') : onAsk(radarRequest))}
                >
                  {item.paused ? 'Open Scheduled' : 'Look every morning'}
                </Button>
              )}
              {item.key === 'mail' && !item.done && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={mailOpen}
                  onClick={() => setMailOpen(!mailOpen)}
                >
                  {mailOpen ? 'Close' : 'Set up'}
                </Button>
              )}
              {item.key === 'mail' && !item.done && mailOpen && mail.data && (
                <div className="jobs-checklist-mail">
                  <MailSetup view={mail.data} onAsk={onAsk} />
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function History<T>({
  path,
  describe,
  onRestore,
}: {
  path: string;
  describe(entry: JobRevision<T>): string;
  onRestore(entry: JobRevision<T>): Promise<void>;
}) {
  const format = useDateFormat();
  const [entries, setEntries] = useState<JobRevision<T>[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  useEffect(() => {
    let active = true;
    api<JobRevision<T>[]>(path).then(
      (value) => active && setEntries(value),
      (cause) => active && setError(errorMessage(cause)),
    );
    return () => {
      active = false;
    };
  }, [path]);
  if (error) return <Notice>Could not load earlier versions. {error}</Notice>;
  if (!entries) return <Loading label="Loading earlier versions…" />;
  if (!entries.length) return <p className="muted">No earlier versions yet.</p>;
  return (
    <ol className="jobs-history" role="list">
      {entries.map((entry, index) => (
        <li key={entry.id}>
          <span>
            Version {entry.revision} · {entry.actor === 'owner' ? 'you' : 'Nod'} ·{' '}
            <time dateTime={entry.createdAt}>{formatDateTime(entry.createdAt, format)}</time> ·{' '}
            {describe(entry)}
          </span>
          {index > 0 && (
            <Button
              size="sm"
              variant="ghost"
              disabled={Boolean(busy)}
              onClick={async () => {
                setBusy(entry.id);
                setError('');
                try {
                  await onRestore(entry);
                } catch (cause) {
                  setError(errorMessage(cause));
                } finally {
                  setBusy('');
                }
              }}
            >
              {busy === entry.id ? 'Restoring…' : 'Restore'}
            </Button>
          )}
        </li>
      ))}
    </ol>
  );
}

function CvCard({ cv }: { cv: JobCv }) {
  const format = useDateFormat();
  const [editing, setEditing] = useState<{ base: number; label: string; markdown: string } | null>(
    null,
  );
  useUnsaved(
    `cvs:${cv.id}`,
    Boolean(editing && (editing.label !== cv.label || editing.markdown !== cv.markdown)),
  );
  const [history, setHistory] = useState(false);
  const [confirming, setConfirming] = useState<'archive' | 'delete' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const act = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError('');
    try {
      await run();
      refreshAll();
      return true;
    } catch (cause) {
      setError(errorMessage(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const start = () => setEditing({ base: cv.revision, label: cv.label, markdown: cv.markdown });
  return (
    <article className="saved-plan jobs-cv">
      <div className="saved-plan-title">
        <h2>{cv.label}</h2>
        {cv.isMain && <span className="jobs-badge jobs-badge-main">Main</span>}
        <span className="jobs-badge">
          {cv.converting ? 'Converting' : cv.status === 'ready' ? 'Ready' : 'Not converted'}
        </span>
      </div>
      <p className="jobs-meta">
        {cv.file ? (
          <a href={cv.file.url} target="_blank" rel="noreferrer">
            {cv.file.name}
          </a>
        ) : (
          'File unavailable'
        )}
        {cv.pdf && cv.pdf.id !== cv.file?.id && (
          <>
            {' · '}
            <a href={cv.pdf.url} target="_blank" rel="noreferrer">
              PDF
            </a>
          </>
        )}
        {' · Updated '}
        <time dateTime={cv.updatedAt}>{formatDateTime(cv.updatedAt, format)}</time>
      </p>
      {editing ? (
        <form
          className="form-stack"
          onSubmit={async (event) => {
            event.preventDefault();
            let base = editing.base;
            const saved = await act(async () => {
              base = (
                await send<JobCv>(`/api/jobs/cvs/${cv.id}`, 'PATCH', {
                  label: editing.label,
                  markdown: editing.markdown,
                  revision: editing.base,
                })
              ).revision;
            });
            if (saved)
              setEditing((now) =>
                now && (now.label !== editing.label || now.markdown !== editing.markdown)
                  ? { ...now, base }
                  : null,
              );
          }}
        >
          {cv.revision !== editing.base && (
            <Notice kind="info">
              A newer version of this CV&apos;s text was saved while you were editing.{' '}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setEditing({ ...editing, base: cv.revision, markdown: cv.markdown })}
              >
                Load the newer version
              </Button>
            </Notice>
          )}
          <Field label="Name">
            <Input
              value={editing.label}
              maxLength={80}
              onChange={(event) => setEditing({ ...editing, label: event.target.value })}
            />
          </Field>
          <Field label="CV text" hint="Markdown. Nod uses this text for scoring and messages.">
            <textarea
              className="input jobs-markdown"
              dir="auto"
              value={editing.markdown}
              onChange={(event) => setEditing({ ...editing, markdown: event.target.value })}
            />
          </Field>
          <div className="jobs-actions">
            <Button type="submit" size="sm" disabled={busy || !editing.label.trim()}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : (
        <div className="jobs-actions">
          {!cv.isMain && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => void act(() => post(`/api/jobs/cvs/${cv.id}/main`))}
            >
              Mark as main
            </Button>
          )}
          <Button size="sm" variant="ghost" onClick={start}>
            Edit
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-expanded={history}
            onClick={() => setHistory(!history)}
          >
            History
          </Button>
          {cv.status === 'converting' && !cv.converting && (
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void act(() => post(`/api/jobs/cvs/${cv.id}/convert`))}
            >
              Convert again
            </Button>
          )}
          {confirming ? (
            <>
              <Button
                size="sm"
                variant="destructive"
                disabled={busy}
                onClick={() =>
                  void act(() =>
                    confirming === 'archive'
                      ? post(`/api/jobs/cvs/${cv.id}/archive`)
                      : send(`/api/jobs/cvs/${cv.id}`, 'DELETE'),
                  )
                }
              >
                {confirming === 'archive'
                  ? 'Archive this CV'
                  : 'Delete this CV and its PDF; the copy in the chat stays'}
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming(null)}>
                Keep
              </Button>
            </>
          ) : (
            <>
              <Button size="sm" variant="ghost" onClick={() => setConfirming('archive')}>
                Archive
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirming('delete')}>
                Delete
              </Button>
            </>
          )}
        </div>
      )}
      {history && !editing && (
        <History<{ markdown: string }>
          key={cv.revision}
          path={`/api/jobs/cvs/${cv.id}/revisions`}
          describe={(entry) => `${entry.data.markdown.length} characters`}
          onRestore={async (entry) => {
            await post(`/api/jobs/cvs/${cv.id}/revisions/${entry.id}/restore`);
            refreshAll();
          }}
        />
      )}
      {error && <Notice>{error}</Notice>}
    </article>
  );
}

function Cvs() {
  const cvs = usePageData<JobCv[]>('/api/jobs/cvs');
  const input = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const upload = async (file: File) => {
    setUploading(true);
    setMessage(null);
    try {
      const body = new FormData();
      body.append('file', file);
      const artifact = await api<Artifact>('/api/uploads', { method: 'POST', body });
      const result = await post<{ cv: JobCv; conversion: string }>('/api/jobs/cvs', {
        uploadId: artifact.id,
        label: file.name.replace(/\.[^.]+$/, '').slice(0, 80) || 'CV',
      });
      setMessage(
        result.conversion === 'started'
          ? {
              kind: 'info',
              text: `Nod is converting ${result.cv.label} in a new chat and will draft your profile from it.`,
            }
          : {
              kind: 'error',
              text: `The CV is saved, but its conversion didn't start: ${result.conversion}`,
            },
      );
      refreshAll();
    } catch (cause) {
      setMessage({ kind: 'error', text: errorMessage(cause) });
    } finally {
      setUploading(false);
      if (input.current) input.current.value = '';
    }
  };
  return (
    <div className="jobs-panel">
      <div className="jobs-toolbar">
        <p>PDF or Word. The main CV is the one Nod sends and scores against.</p>
        <input
          ref={input}
          type="file"
          hidden
          accept=".pdf,.docx,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
          }}
        />
        <Button size="sm" disabled={uploading} onClick={() => input.current?.click()}>
          {uploading ? 'Uploading…' : 'Add a CV'}
        </Button>
      </div>
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      {cvs.error && <Notice>Could not load your CVs. {cvs.error}</Notice>}
      {!cvs.data ? (
        !cvs.error && <Loading label="Loading CVs…" />
      ) : cvs.data.length ? (
        <div className="saved-plan-list">
          {cvs.data.map((cv) => (
            <CvCard key={cv.id} cv={cv} />
          ))}
        </div>
      ) : (
        <p className="muted">No CVs yet.</p>
      )}
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function keptEdits<D>(now: D, sent: D, saved: D): D {
  if (same(now, sent)) return saved;
  if (Array.isArray(now)) return now;
  const [before, after] = [sent, saved] as Array<Record<string, unknown>>;
  return Object.fromEntries(
    Object.entries(now as Record<string, unknown>).map(([key, value]) => [
      key,
      same(value, before![key]) ? after![key] : value,
    ]),
  ) as D;
}

function useDraft<T, D>(data: T | null, revision: (value: T) => number, draft: (value: T) => D) {
  const [state, setState] = useState<{ base: number; value: D; saved: D } | null>(null);
  const load = (value: T) => {
    const saved = draft(value);
    setState({ base: revision(value), value: saved, saved });
  };
  const unsaved = Boolean(state && !same(state.value, state.saved));
  useEffect(() => {
    if (data && (!state || (!unsaved && revision(data) !== state.base))) load(data);
  }, [data, state, unsaved, revision, draft]);
  return {
    state,
    unsaved,
    stale: Boolean(data && state && revision(data) !== state.base),
    edit: (value: D) => state && setState({ ...state, value }),
    reset: () => data && load(data),
    replace: load,
    keep: (value: T, sent: D) =>
      setState((now) => {
        const saved = draft(value);
        return {
          base: revision(value),
          value: now ? keptEdits(now.value, sent, saved) : saved,
          saved,
        };
      }),
  };
}

const profileRevision = (view: JobProfileView) => view.revision;
const profileDraft = (view: JobProfileView) => toForm(view.profile);

function Profile() {
  const data = usePageData<JobProfileView>('/api/jobs/profile');
  const { state, unsaved, stale, edit, reset, replace, keep } = useDraft(
    data.data,
    profileRevision,
    profileDraft,
  );
  useUnsaved('profile', unsaved);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const [otherLanguage, setOtherLanguage] = useState(false);
  const problem = data.error && <Notice>Could not load your profile. {data.error}</Notice>;
  if (!state || !data.data) return problem || <Loading label="Loading profile…" />;
  const form = state.value;
  const customLanguage =
    otherLanguage ||
    (Boolean(form.languageDefault) && !languageOptions.includes(form.languageDefault));
  const field = (
    key: keyof ProfileForm,
    label: string,
    options: { hint?: string; area?: boolean } = {},
  ) => (
    <Field label={label} hint={options.hint}>
      {options.area ? (
        <textarea
          className="input jobs-list-input"
          dir="auto"
          value={form[key]}
          onChange={(event) => edit({ ...form, [key]: event.target.value })}
        />
      ) : (
        <Input
          dir="auto"
          value={form[key]}
          onChange={(event) => edit({ ...form, [key]: event.target.value })}
        />
      )}
    </Field>
  );
  const saved = toForm(data.data.profile);
  const number = (name: JobNumber) => (
    <Field
      key={name}
      label={jobNumbers[name].label}
      hint={
        form[name].trim()
          ? undefined
          : `Enter ${numberNeeded(name)}. Nod keeps ${saved[name]} until you save a number.`
      }
    >
      <Input
        type="number"
        min={jobNumbers[name].min}
        max={jobNumbers[name].max}
        value={form[name]}
        onChange={(event) => edit({ ...form, [name]: event.target.value })}
      />
    </Field>
  );
  return (
    <form
      className="jobs-panel form-stack"
      noValidate
      onSubmit={async (event) => {
        event.preventDefault();
        setSaving(true);
        setMessage(null);
        try {
          const saved = await send<JobProfileView>('/api/jobs/profile', 'PUT', {
            profile: fromForm(form),
            revision: state.base,
          });
          setMessage({ kind: 'success', text: 'Profile saved.' });
          await pageDataCache.refresh('/api/jobs/profile', true);
          keep(saved, form);
          refreshAll();
        } catch (cause) {
          setMessage({ kind: 'error', text: errorMessage(cause) });
        } finally {
          setSaving(false);
        }
      }}
    >
      {problem}
      <p className="muted">
        Nod drafts this from your main CV. Change anything here. Scans need a target role and a
        region; messages need your name and what your templates use.
      </p>
      {stale && (
        <Notice kind="info">
          The profile changed since you opened it.{' '}
          <Button type="button" size="sm" variant="ghost" onClick={reset}>
            Load the newer version
          </Button>
        </Notice>
      )}
      {field('name', 'Name in messages')}
      {field('intro', 'Introduction', {
        hint: 'One line, as you’d introduce yourself.',
        area: true,
      })}
      {field('location', 'Location')}
      {field('targetRoles', 'Target roles', { hint: 'One per line.', area: true })}
      {field('regions', 'Regions', { hint: 'One per line.', area: true })}
      {field('languages', 'Languages you speak', { hint: 'One per line.', area: true })}
      <Field label="Message language" hint="Used when no country rule below matches.">
        {languageSelect(form.languageDefault, customLanguage, [], (tag) => {
          setOtherLanguage(tag === null);
          if (tag !== null) edit({ ...form, languageDefault: tag });
        })}
      </Field>
      {customLanguage &&
        field('languageDefault', 'Language tag', { hint: 'Such as en, fr or pt-BR.' })}
      {field('byCountry', 'Language by country', {
        hint: 'One per line, such as XX = fr-XX, with the company’s two-letter country code.',
        area: true,
      })}
      {field('programmes', 'Programmes and tracks', {
        hint: 'One per line: programme @ company: track, track. People at other companies get the job Nod found there instead.',
        area: true,
      })}
      {field('workAuthorization', 'Work authorization')}
      {field('links', 'Links', { hint: 'One per line: label: https://…', area: true })}
      <div className="jobs-numbers">
        {number('inviteLimits.daily')}
        {number('inviteLimits.weekly')}
        {number('noLuck.noAcceptDays')}
        {number('noLuck.noReplyDays')}
        {number('followUpDays')}
        {number('waves.size')}
        {number('waves.max')}
      </div>
      <p className="field-hint">
        Nod suggests inviting a company's people in waves. The next wave opens once everyone in the
        earlier ones had their chance; it stops at the first referral, and a company counts as no
        luck only once the most people were invited and none of them helped.
      </p>
      <div className="jobs-numbers">
        {number('applyLimits.daily')}
        {number('applyLimits.perCompany')}
      </div>
      <p className="field-hint">
        When a company counts as no luck, Nod opens one chat to apply on its own careers site, at
        most this many a day in your time zone, and 0 turns this off. It asks you before each final
        Submit while your rule says so, as the rule in the job search help does.
      </p>
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      <div className="jobs-actions">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? 'Saving…' : 'Save profile'}
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={!unsaved} onClick={reset}>
          Undo changes
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          aria-expanded={history}
          onClick={() => setHistory(!history)}
        >
          History
        </Button>
      </div>
      {history && (
        <History<{ profile: JobProfile }>
          key={data.data.revision}
          path="/api/jobs/profile/revisions"
          describe={(entry) => entry.data.profile.name || 'no name'}
          onRestore={async (entry) => {
            const restored = await post<JobProfileView>(
              `/api/jobs/profile/revisions/${entry.id}/restore`,
            );
            await pageDataCache.refresh('/api/jobs/profile', true);
            replace(restored);
            refreshAll();
          }}
        />
      )}
    </form>
  );
}

type TemplateDraft = JobTemplate & { custom: boolean };

const templatesRevision = (view: JobTemplatesView) => view.revision;
const templatesDraft = (view: JobTemplatesView): TemplateDraft[] =>
  view.templates.map(({ language, body, greetings }) => ({
    language,
    body,
    greetings,
    custom: !languageOptions.includes(language),
  }));
const savedTemplate = ({ language, body, greetings }: TemplateDraft): JobTemplate => ({
  language: language.trim(),
  body,
  greetings: Object.fromEntries(
    Object.entries(greetings)
      .map(([key, value]) => [key, value.trim()] as const)
      .filter(([, value]) => value),
  ),
});

function Templates() {
  const data = usePageData<JobTemplatesView>('/api/jobs/templates');
  const { state, unsaved, stale, edit, reset, keep } = useDraft(
    data.data,
    templatesRevision,
    templatesDraft,
  );
  useUnsaved('templates', unsaved);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<Message>(null);
  const areas = useRef<Array<HTMLTextAreaElement | null>>([]);
  const problem = data.error && <Notice>Could not load your templates. {data.error}</Notice>;
  if (!state || !data.data) return problem || <Loading label="Loading templates…" />;
  const list = state.value;
  const change = (index: number, value: Partial<TemplateDraft>) =>
    edit(list.map((entry, position) => (position === index ? { ...entry, ...value } : entry)));
  const insert = (index: number, name: string) => {
    const area = areas.current[index];
    const body = list[index]!.body;
    const token = `{${name}}`;
    const start = area?.selectionStart ?? body.length;
    const end = area?.selectionEnd ?? body.length;
    change(index, { body: body.slice(0, start) + token + body.slice(end) });
    requestAnimationFrame(() => {
      area?.focus();
      area?.setSelectionRange(start + token.length, start + token.length);
    });
  };
  return (
    <form
      className="jobs-panel form-stack"
      onSubmit={async (event) => {
        event.preventDefault();
        setSaving(true);
        setMessage(null);
        try {
          const saved = await send<JobTemplatesView>('/api/jobs/templates', 'PUT', {
            templates: list.map(savedTemplate),
            revision: state.base,
          });
          setMessage({ kind: 'success', text: 'Templates saved.' });
          await pageDataCache.refresh('/api/jobs/templates', true);
          keep(saved, list);
          refreshAll();
        } catch (cause) {
          setMessage({ kind: 'error', text: errorMessage(cause) });
        } finally {
          setSaving(false);
        }
      }}
    >
      {problem}
      <p className="muted">
        Referral messages, one per language. Nod fills the fields in braces for each person.
        {data.data.examples && ' These are examples until you save your own.'}
      </p>
      {stale && (
        <Notice kind="info">
          The templates changed since you opened them.{' '}
          <Button type="button" size="sm" variant="ghost" onClick={reset}>
            Load the newer version
          </Button>
        </Notice>
      )}
      {list.map((entry, index) => {
        const dir = textDirection(entry.language);
        const taken = list
          .filter((_, position) => position !== index)
          .map((other) => other.language);
        const unknown = unknownPlaceholders(entry.body);
        const broken = brokenPlaceholders(entry.body);
        return (
          <fieldset key={index} className="saved-plan jobs-template">
            <div className="jobs-numbers">
              <Field label="Language">
                {languageSelect(entry.language, entry.custom, taken, (tag) =>
                  change(index, tag === null ? { custom: true } : { language: tag, custom: false }),
                )}
              </Field>
              {entry.custom && (
                <Field label="Language tag" hint="Such as en, fr or pt-BR.">
                  <Input
                    value={entry.language}
                    onChange={(event) => change(index, { language: event.target.value })}
                  />
                </Field>
              )}
            </div>
            <div className="jobs-numbers">
              {greetingFields.map(({ key, label }) => (
                <Field key={key} label={label}>
                  <Input
                    dir={dir}
                    value={entry.greetings[key] ?? ''}
                    onChange={(event) =>
                      change(index, {
                        greetings: { ...entry.greetings, [key]: event.target.value },
                      })
                    }
                  />
                </Field>
              ))}
            </div>
            <p className="field-hint">
              In your time zone, Nod uses the morning greeting from 5:00 to 11:59, the afternoon one
              from 12:00 to 16:59 and the evening one from 17:00 to 4:59, and Any time when that one
              is empty.
            </p>
            <Field label="Message">
              <textarea
                ref={(element) => {
                  areas.current[index] = element;
                }}
                className="input jobs-message"
                dir={dir}
                value={entry.body}
                onChange={(event) => change(index, { body: event.target.value })}
              />
            </Field>
            <div className="jobs-chips" role="group" aria-label="Insert a field">
              {jobPlaceholders.map((name) => (
                <button
                  key={name}
                  type="button"
                  className="jobs-chip"
                  title={`Insert {${name}}`}
                  onClick={() => insert(index, name)}
                >
                  {placeholderLabels[name]}
                </button>
              ))}
            </div>
            {broken.length > 0 && (
              <Notice>
                A brace is missing around {broken.map((text) => `"${text}"`).join(', ')}. Use the
                fields above.
              </Notice>
            )}
            {unknown.length > 0 && (
              <Notice>
                Nod can&apos;t fill {unknown.map((name) => `{${name}}`).join(', ')}. Use the fields
                above.
              </Notice>
            )}
            <div className="jobs-actions">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => edit(list.filter((_, position) => position !== index))}
              >
                Remove
              </Button>
            </div>
          </fieldset>
        );
      })}
      {message && <Notice kind={message.kind}>{message.text}</Notice>}
      <div className="jobs-actions">
        <Button type="submit" size="sm" disabled={saving}>
          {saving ? 'Saving…' : 'Save templates'}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => edit([...list, { language: '', body: '', greetings: {}, custom: false }])}
        >
          Add a language
        </Button>
        <Button type="button" size="sm" variant="ghost" disabled={!unsaved} onClick={reset}>
          Undo changes
        </Button>
      </div>
    </form>
  );
}

const edited: Array<{ name: JobView; panel: ReactNode }> = [
  { name: 'cvs', panel: <Cvs /> },
  { name: 'profile', panel: <Profile /> },
  { name: 'templates', panel: <Templates /> },
];

export function Jobs({ onAsk }: { onAsk(text: string, newChat?: boolean): void }) {
  const tabsId = useId();
  const address = useJobsAddress();
  const setup = usePageData<JobSetup>('/api/jobs/setup');
  const cvs = usePageData<JobCv[]>('/api/jobs/cvs');
  const view: JobView = address.view ?? (cvs.data?.length ? 'postings' : 'cvs');
  const unsaved = useUnsavedJobs();
  const ask = (text: string, newChat?: boolean) => unsaved.leaving(() => onAsk(text, newChat));
  const [opened, setOpened] = useState<ReadonlySet<JobView>>(new Set());
  if (!opened.has(view)) setOpened(new Set([...opened, view]));
  const label = (name: string, tab: string) =>
    unsaved.ids.some((id) => id.split(':')[0] === tab) ? (
      <>
        {name} <span className="jobs-unsaved" role="img" aria-label="unsaved changes" />
      </>
    ) : (
      name
    );
  useEffect(() => {
    document
      .getElementById(`${tabsId}-${view}`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [tabsId, view, cvs.data?.length]);
  useEffect(
    () =>
      subscribeAppEvents(undefined, {
        open: refreshAll,
        error() {},
        message: (event) => {
          if (JSON.parse(event.data).type === 'jobs') refreshAll();
        },
      }),
    [],
  );
  return (
    <div className="content-page secondary-page jobs-page" data-analytics-private>
      {setup.data && <Checklist setup={setup.data} view={view} onAsk={ask} />}
      <Automation onAsk={ask} />
      <Tabs
        id={tabsId}
        panelId={`${tabsId}-panel`}
        label="Job search views"
        value={view}
        items={[
          { value: 'postings', label: 'Postings' },
          { value: 'companies', label: 'Companies' },
          { value: 'cvs', label: label('CVs', 'cvs'), count: cvs.data?.length },
          { value: 'profile', label: label('Profile', 'profile') },
          { value: 'templates', label: label('Templates', 'templates') },
          { value: 'sources', label: 'Sources' },
          { value: 'helper', label: 'Helper' },
        ]}
        onValueChange={(next) => openJobs(next)}
      />
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${view}`}>
        <UnsavedJobs.Provider value={unsaved.mark}>
          {edited.map(
            ({ name, panel }) =>
              opened.has(name) && (
                <div key={name} hidden={view !== name}>
                  {panel}
                </div>
              ),
          )}
        </UnsavedJobs.Provider>
        {view === 'postings' && (
          <Postings
            radar={setup.data?.items.some((item) => item.key === 'radar' && item.done) ?? false}
            onAsk={ask}
          />
        )}
        {view === 'companies' && <Companies open={address.company} />}
        {view === 'sources' && <Sources onAsk={ask} />}
        {view === 'helper' && <Helper />}
      </div>
      {unsaved.dialog}
    </div>
  );
}
