import { setTimeout as wait } from 'node:timers/promises';
import type { JobMap, MappedJob } from '../../ports/job-sources.ts';

const address = 'https://mcp.career-ops.org/mcp';
const pageSize = 50;
const mostPages = 4;
const mostRequests = 24;
const requestGap = 1_100;
const requestTimeout = 10_000;

type Card = {
  listed?: unknown;
  title?: unknown;
  url?: unknown;
  employer?: { name?: unknown } | null;
  locations?: unknown;
  posted_on?: unknown;
};

const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');

function mapped(card: Card | null): MappedJob[] {
  if (!card || typeof card !== 'object' || card.listed === false) return [];
  const url = text(card.url);
  const title = text(card.title);
  if (!title || !/^https?:\/\//i.test(url)) return [];
  const posted = Date.parse(text(card.posted_on));
  return [
    {
      url,
      title,
      company: text(card.employer?.name),
      location: (Array.isArray(card.locations) ? card.locations : [])
        .map(text)
        .filter(Boolean)
        .join('; '),
      postedAt: Number.isNaN(posted) ? null : new Date(posted).toISOString(),
    },
  ];
}

export function createJobMap(options: { fetch?: typeof fetch; gap?: number } = {}): JobMap {
  const request = options.fetch ?? fetch;
  const page = async (filters: Record<string, unknown>, signal: AbortSignal) => {
    const response = await request(address, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'MCP-Protocol-Version': '2025-06-18',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'search_postings', arguments: filters },
      }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(requestTimeout)]),
    });
    if (!response.ok) throw new Error(`The career-ops Map answered HTTP ${response.status}.`);
    const { result, error } = (await response.json()) as {
      result?: {
        isError?: boolean;
        structuredContent?: {
          results?: unknown;
          next_cursor?: unknown;
          paused?: unknown;
          error?: unknown;
        };
      };
      error?: { message?: unknown };
    };
    const found = result?.structuredContent;
    if (found?.paused === true) throw new Error('The career-ops Map is paused for now.');
    if (error || result?.isError || !Array.isArray(found?.results))
      throw new Error(
        `The career-ops Map refused the search: ${(text(error?.message) || text(found?.error) || 'its answer has no results').slice(0, 200)}.`,
      );
    return {
      jobs: (found.results as Array<Card | null>).flatMap(mapped),
      cursor: text(found.next_cursor),
    };
  };
  return {
    async search({ queries, countries, since, signal }) {
      const jobs = new Map<string, MappedJob>();
      let requests = 0;
      let more = false;
      try {
        for (const country of countries)
          for (const query of queries) {
            let cursor = '';
            for (let pages = 0; pages < mostPages; pages++) {
              if (requests >= mostRequests) return { jobs: [...jobs.values()], more: true };
              if (requests++) await wait(options.gap ?? requestGap, undefined, { signal });
              const read = await page(
                {
                  query,
                  candidate_country: country,
                  first_seen_since: since.toISOString(),
                  limit: pageSize,
                  ...(cursor ? { cursor } : {}),
                },
                signal,
              );
              for (const job of read.jobs) jobs.set(job.url, job);
              cursor = read.cursor;
              if (!cursor) break;
            }
            more ||= Boolean(cursor);
          }
      } catch (error) {
        signal.throwIfAborted();
        return {
          jobs: [...jobs.values()],
          more: true,
          problem: error instanceof Error ? error.message : String(error),
        };
      }
      return { jobs: [...jobs.values()], more };
    },
  };
}
