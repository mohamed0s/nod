import { useState } from 'react';
import type { BotChoices, BotLimits } from '../../shared/bot-limits';
import { skillTitle } from '../../shared/memory';
import { usePageData } from '../hooks/use-page-data';
import { errorMessage } from '../lib/api';
import type { Bot } from '../lib/bots';
import { Checkbox, Switch } from '../ui/check-controls';
import { ChevronRight } from '../ui/icons';
import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
  Loading,
  Notice,
} from '../ui/ui';
import './bot-settings.css';
import './bot-limits.css';

type Kind = 'apps' | 'skills';
type Choice = { id: string; label: string; within?: string };
type Group = { title?: string; choices: Choice[] };
type Save = (change: BotLimits) => Promise<unknown>;

const words = {
  apps: {
    label: 'Apps',
    all: 'All connected apps',
    hint: 'Also the ones you connect later.',
    covers:
      'Nod refuses every other app. The browser, saved sign-ins and files on your computer are not covered.',
    empty: 'No apps are connected.',
    gone: 'not connected',
  },
  skills: {
    label: 'Skills',
    all: 'All skills',
    hint: 'Also the ones added later.',
    covers: 'Nod refuses every other skill. The basics, such as cards and schedules, always work.',
    empty: 'There are no skills yet.',
    gone: 'not available',
  },
} as const;

function groupsOf(kind: Kind, choices: BotChoices, chosen: string[]): Group[] {
  const groups: Group[] =
    kind === 'apps'
      ? [
          {
            choices: choices.apps.flatMap((app) => [
              { id: app.slug, label: app.name },
              ...(app.accounts.length > 1 || app.accounts.some(({ id }) => chosen.includes(id))
                ? app.accounts.map(({ id, label }) => ({ id, label, within: app.slug }))
                : []),
            ]),
          },
        ]
      : [
          { title: 'Your skills', own: true },
          { title: 'Built in', own: false },
        ].map(({ title, own }) => ({
          title,
          choices: choices.skills
            .filter((skill) => skill.own === own)
            .map(({ name }) => ({ id: name, label: skillTitle(name) })),
        }));
  const known = new Set(groups.flatMap((group) => group.choices.map(({ id }) => id)));
  const gone = chosen.filter((id) => !known.has(id));
  return [
    ...groups,
    {
      choices: gone.map((id) => ({
        id,
        label: `${/^[\da-f-]{36}$/i.test(id) ? 'An account' : skillTitle(id)} (${words[kind].gone})`,
      })),
    },
  ].filter((group) => group.choices.length);
}

function LimitDialog({
  bot,
  kind,
  onSave,
  onClose,
}: {
  bot: Bot;
  kind: Kind;
  onSave: Save;
  onClose(): void;
}) {
  const saved = bot[kind] ?? null;
  const choices = usePageData<BotChoices>('/api/bots/choices');
  const [picked, setPicked] = useState(saved);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const text = words[kind];
  const chosen = picked ?? [];
  const groups = choices.data ? groupsOf(kind, choices.data, saved ?? []) : [];
  const top = groups.flatMap((group) => group.choices.filter(({ within }) => !within));
  const every = top.map(({ id }) => id);
  const toggle = ({ id }: Choice, on: boolean) => {
    const inside = groups.flatMap((group) =>
      group.choices.filter(({ within }) => within === id).map((choice) => choice.id),
    );
    setPicked([
      ...chosen.filter((item) => item !== id && !inside.includes(item)),
      ...(on ? [id] : []),
    ]);
  };
  async function save() {
    setBusy(true);
    setError('');
    try {
      await onSave({ [kind]: picked });
      onClose();
    } catch (cause) {
      setError(errorMessage(cause));
      setBusy(false);
    }
  }
  return (
    <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
      <DialogContent className="bot-limit-dialog">
        <DialogTitle>
          {text.label} {bot.name} can use
        </DialogTitle>
        <DialogDescription>{text.covers}</DialogDescription>
        <label className="bot-limit-all">
          <span>
            <strong>{text.all}</strong>
            <small>{text.hint}</small>
          </span>
          <Switch
            checked={!picked}
            disabled={busy || !choices.data}
            onCheckedChange={(all) => setPicked(all ? null : (saved ?? every))}
          />
        </label>
        {picked && (
          <>
            <div className="bot-limit-list" role="group" aria-label={text.label}>
              {groups.map((group, index) => (
                <div key={group.title ?? index} className="bot-limit-group">
                  {group.title && <h3>{group.title}</h3>}
                  {group.choices.map((choice) => {
                    const covered = choice.within !== undefined && chosen.includes(choice.within);
                    return (
                      <label
                        key={choice.id}
                        className={
                          choice.within ? 'bot-limit-choice is-nested' : 'bot-limit-choice'
                        }
                      >
                        <Checkbox
                          checked={covered || chosen.includes(choice.id)}
                          disabled={busy || covered}
                          onCheckedChange={(on) => toggle(choice, on)}
                        />
                        <span>{choice.label}</span>
                      </label>
                    );
                  })}
                </div>
              ))}
              {!groups.length && <p>{text.empty}</p>}
            </div>
            {top.length > 1 && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="bot-limit-every"
                disabled={busy}
                onClick={() => setPicked(chosen.length ? [] : every)}
              >
                {chosen.length ? 'Clear all' : 'Select all'}
              </Button>
            )}
          </>
        )}
        {!choices.data && !choices.error && <Loading />}
        {(error || choices.error) && <Notice kind="error">{error || choices.error}</Notice>}
        <div className="bot-limit-actions">
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="button"
            disabled={busy || !choices.data || JSON.stringify(picked) === JSON.stringify(saved)}
            onClick={() => void save()}
          >
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function LimitRow({ bot, kind, onSave }: { bot: Bot; kind: Kind; onSave: Save }) {
  const [open, setOpen] = useState(false);
  const { label, all } = words[kind];
  const chosen = bot[kind];
  return (
    <div className="panel-row">
      <button
        type="button"
        className="panel-row-head"
        aria-label={`Choose the ${label.toLowerCase()} ${bot.name} can use`}
        onClick={() => setOpen(true)}
      >
        <span>{label}</span>
        <span className="panel-row-value">
          {!chosen ? all : chosen.length ? `${chosen.length} chosen` : 'None'}
        </span>
        <ChevronRight size={14} aria-hidden="true" className="panel-row-icon" />
      </button>
      {open && <LimitDialog bot={bot} kind={kind} onSave={onSave} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function BotLimitRows({ bot, onSave }: { bot: Bot; onSave: Save }) {
  return (
    <>
      <LimitRow bot={bot} kind="apps" onSave={onSave} />
      <LimitRow bot={bot} kind="skills" onSave={onSave} />
    </>
  );
}
