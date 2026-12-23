import { useEffect, useRef, useState } from 'react';
import { Button, SearchField } from '../ui/ui';

export function useKept<T>(data: T | null, list: string) {
  const kept = useRef({ data, list });
  if (data || kept.current.list !== list) kept.current = { data, list };
  return kept.current.data;
}

export function JobSearch({
  label,
  search,
  onSearch,
}: {
  label: string;
  search: string;
  onSearch(search: string): void;
}) {
  const [text, setText] = useState(search);
  const latest = useRef(onSearch);
  latest.current = onSearch;
  useEffect(() => {
    if (text.trim() === search) return;
    const timer = setTimeout(() => latest.current(text.trim()), text.trim() ? 250 : 0);
    return () => clearTimeout(timer);
  }, [text, search]);
  return (
    <SearchField
      value={text}
      maxLength={80}
      placeholder={label}
      aria-label={label}
      onChange={(event) => setText(event.target.value)}
      onClear={() => setText('')}
    />
  );
}

export function DeleteButton({
  label = 'Delete',
  confirm,
  disabled,
  onDelete,
}: {
  label?: string;
  confirm: string;
  disabled: boolean;
  onDelete(): void;
}) {
  const [asking, setAsking] = useState(false);
  return asking ? (
    <>
      <Button size="sm" variant="destructive" disabled={disabled} onClick={onDelete}>
        {confirm}
      </Button>
      <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setAsking(false)}>
        Keep
      </Button>
    </>
  ) : (
    <Button size="sm" variant="ghost" disabled={disabled} onClick={() => setAsking(true)}>
      {label}
    </Button>
  );
}
