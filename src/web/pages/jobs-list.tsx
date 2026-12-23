import { useEffect, useRef, useState } from 'react';
import { SearchField } from '../ui/ui';

export function useKept<T>(data: T | null, list: string) {
  const kept = useRef({ data, list });
  if (data || kept.current.list !== list) kept.current = { data, list };
  return kept.current.data;
}

export function JobSearch({ label, onSearch }: { label: string; onSearch(search: string): void }) {
  const [text, setText] = useState('');
  const latest = useRef(onSearch);
  latest.current = onSearch;
  useEffect(() => {
    const timer = setTimeout(() => latest.current(text.trim()), text.trim() ? 250 : 0);
    return () => clearTimeout(timer);
  }, [text]);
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
