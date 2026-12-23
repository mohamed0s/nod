import { useId, useState } from 'react';
import type {
  JobOpening,
  JobOpeningChoice,
  JobOpeningOption,
  JobPerson,
} from '../../shared/job-companies';
import { Button, Input } from '../ui/ui';

const keyOf = (choice: JobOpeningChoice) => JSON.stringify(choice);
const another = 'another';

function optionText({ name, score, quick }: JobOpeningOption) {
  return score === null ? name : `${name} (${score.toFixed(1)}${quick ? ', quick look' : ''})`;
}

export function openingHint({ opening, draftInfo }: Pick<JobPerson, 'opening' | 'draftInfo'>) {
  if (!opening) return '';
  return [
    opening.closed
      ? 'This job is closed, or you skipped or deleted it, so choose another.'
      : opening.by === 'guess'
        ? 'Nod picked this one, so check it before you send the message.'
        : '',
    opening.closed || opening.score === null
      ? ''
      : opening.quick
        ? 'Nod only had a quick look at this job: read it to see that it fits you.'
        : opening.score < 3
          ? `This job scored ${opening.score.toFixed(1)}, so it may not fit you.`
          : '',
    draftInfo?.otherPosition
      ? 'Your message doesn’t mention it: select Remake, or add {programme} or {role} to your template.'
      : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function OpeningSelect({
  label,
  opening,
  openings,
  automatic = false,
  disabled,
  onChoose,
}: {
  label: string;
  opening: JobOpening | null;
  openings: JobOpeningOption[];
  automatic?: boolean;
  disabled: boolean;
  onChoose(choice: JobOpeningChoice | null): void;
}) {
  const id = useId();
  const [typed, setTyped] = useState<string | null>(null);
  const guessed = opening?.by === 'guess';
  const chosen = opening && !(automatic && guessed) ? keyOf(opening.choice) : '';
  const listed = openings.some((entry) => keyOf(entry.choice) === chosen);
  return (
    <>
      <label className="jobs-inline-field jobs-opening" htmlFor={id}>
        <span>{label}</span>
        <select
          id={id}
          className="input"
          value={typed === null ? chosen : another}
          disabled={disabled}
          onChange={(event) => {
            const { value } = event.target;
            setTyped(value === another ? '' : null);
            if (value !== another) onChoose(value ? (JSON.parse(value) as JobOpeningChoice) : null);
          }}
        >
          {(automatic || !chosen) && (
            <option value="">
              {automatic
                ? `Nod picks${opening && guessed ? `: ${opening.name}` : ''}`
                : 'Choose a position'}
            </option>
          )}
          {opening && chosen && !listed && <option value={chosen}>{opening.name}</option>}
          {openings.map((entry) => (
            <option key={keyOf(entry.choice)} value={keyOf(entry.choice)}>
              {optionText(entry)}
            </option>
          ))}
          <option value={another}>Another position…</option>
        </select>
      </label>
      {typed !== null && (
        <form
          className="jobs-actions jobs-opening-typed"
          onSubmit={(event) => {
            event.preventDefault();
            setTyped(null);
            onChoose({ position: typed.trim() });
          }}
        >
          <Input
            autoFocus
            dir="auto"
            maxLength={160}
            aria-label="Position"
            placeholder="Such as Work Experience Programme"
            value={typed}
            onChange={(event) => setTyped(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={disabled || !typed.trim()}>
            Save
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={() => setTyped(null)}>
            Cancel
          </Button>
        </form>
      )}
    </>
  );
}
