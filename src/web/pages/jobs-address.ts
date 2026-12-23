import { useEffect, useRef, useState } from 'react';
import { navigate, replaceNavigation } from '../lib/navigation';

export const jobViews = [
  'postings',
  'companies',
  'cvs',
  'profile',
  'templates',
  'sources',
  'helper',
] as const;
export type JobView = (typeof jobViews)[number];
type Address = { view: JobView | null; company: string | null };

export function jobsPath(view: JobView, company?: string | null) {
  return `/jobs?${new URLSearchParams({ tab: view, ...(company ? { company } : {}) })}`;
}

export const openJobs = (view: JobView, company?: string | null) =>
  navigate(jobsPath(view, company));

export function jobsAddress(search: string): Address {
  const query = new URLSearchParams(search);
  const view = jobViews.find((name) => name === query.get('tab')) ?? null;
  return { view, company: view === 'companies' ? query.get('company') : null };
}

export function useJobsAddress() {
  const [address, setAddress] = useState(() => jobsAddress(window.location.search));
  const shown = useRef(address);
  shown.current = address;
  useEffect(() => {
    let away = window.location.pathname !== '/jobs';
    const sync = () => {
      if (window.location.pathname !== '/jobs') {
        away = true;
        return;
      }
      const next = jobsAddress(window.location.search);
      const returned = away;
      away = false;
      const { view, company } = shown.current;
      if (returned && !next.view && view) replaceNavigation(jobsPath(view, company));
      else setAddress(next);
    };
    window.addEventListener('popstate', sync);
    return () => window.removeEventListener('popstate', sync);
  }, []);
  return address;
}
