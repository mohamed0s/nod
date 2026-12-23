import { parseFragment } from 'parse5';
import type { JobTexts } from '../../ports/job-sources.ts';
import { publicUrl, type AddressResolver } from '../agent-browser/network.ts';
import { requestPublicPreview, type PreviewRequest } from './link-preview.ts';

type Node = { nodeName: string; value?: string; childNodes?: Node[] };
type Source = { address: string; text(body: any): unknown[] | null };

const mostBytes = 8 * 1024 * 1024;
const mostText = 100_000;
const deepest = 200;
const blocks = new Set(['p', 'li', 'br', 'div', 'ul', 'ol', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5']);

function plain(html: string, escaped = true): string {
  const parts: string[] = [];
  const visit = (node: Node, depth: number) => {
    if (node.nodeName === '#text') parts.push(node.value ?? '');
    if (depth > deepest || node.nodeName === 'script' || node.nodeName === 'style') return;
    if (blocks.has(node.nodeName)) parts.push('\n');
    for (const child of node.childNodes ?? []) visit(child, depth + 1);
    if (blocks.has(node.nodeName)) parts.push('\n');
  };
  visit(parseFragment(html.slice(0, mostText)) as unknown as Node, 0);
  const text = parts.join('');
  return escaped && /<(?:p|div|ul|li|h\d|br|strong)\b/i.test(text) ? plain(text, false) : text;
}

export function jobSource(raw: string): Source | null {
  let url: URL;
  let path: string[];
  try {
    url = new URL(raw);
    path = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
  if (path.some((part) => !/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,150}$/u.test(part))) return null;
  const host = url.hostname.toLowerCase();
  const [first = '', second = '', third = ''] = path;
  const [org, id, code] = [first, second, third].map(encodeURIComponent);
  if (host === 'jobs.ashbyhq.com' && second)
    return {
      address: `https://api.ashbyhq.com/posting-api/job-board/${org}`,
      text: ({ jobs }) => {
        if (!Array.isArray(jobs)) return [];
        const job = jobs.find((entry: { id?: unknown }) => entry.id === second);
        return job ? [job.descriptionPlain] : null;
      },
    };
  const greenhouse = /^(?:job-)?boards(\.eu)?\.greenhouse\.io$/.exec(host);
  if (greenhouse && second === 'jobs' && /^\d+$/.test(third))
    return {
      address: `https://boards-api${greenhouse[1] ?? ''}.greenhouse.io/v1/boards/${org}/jobs/${code}`,
      text: ({ content }) => [content],
    };
  const lever = /^jobs(\.eu)?\.lever\.co$/.exec(host);
  if (lever && second)
    return {
      address: `https://api${lever[1] ?? ''}.lever.co/v0/postings/${org}/${id}`,
      text: ({ descriptionPlain, lists, additionalPlain }) => [
        ...(Array.isArray(lists) ? lists.map((list: { content?: unknown }) => list.content) : []),
        descriptionPlain,
        additionalPlain,
      ],
    };
  if (/^[a-z0-9-]+\.recruitee\.com$/.test(host) && first === 'o' && second)
    return {
      address: `https://${host}/api/offers/${id}`,
      text: ({ offer }) => [offer?.requirements, offer?.description],
    };
  if (host === 'apply.workable.com' && second === 'j' && third)
    return {
      address: `https://apply.workable.com/api/v2/accounts/${org}/jobs/${code}`,
      text: ({ state, requirements, description }) =>
        state && state !== 'published' ? null : [requirements, description],
    };
  const smart = /^\d+/.exec(second)?.[0];
  if (/^(?:jobs|careers)\.smartrecruiters\.com$/.test(host) && smart)
    return {
      address: `https://api.smartrecruiters.com/v1/companies/${org}/postings/${smart}`,
      text: ({ jobAd }) =>
        ['qualifications', 'jobDescription', 'additionalInformation'].map(
          (section) => jobAd?.sections?.[section]?.text,
        ),
    };
  return null;
}

export function createJobTexts(
  options: { resolver?: AddressResolver; request?: PreviewRequest } = {},
): JobTexts {
  const request = options.request ?? requestPublicPreview;
  return {
    reads: (url) => jobSource(url) !== null,
    async read(urls, signal) {
      const boards = new Map<string, Promise<unknown>>();
      const board = async (address: string) => {
        const response = await request({
          ...(await publicUrl(address, options.resolver)),
          signal,
          maxBytes: mostBytes,
          metadata: false,
          purpose: 'download',
        });
        const { hostname } = new URL(address);
        if (response.status === 404 || response.status === 410) return null;
        if (response.status !== 200)
          throw new Error(`${hostname} answered HTTP ${response.status} for a job's text.`);
        if (response.body.byteLength > mostBytes)
          throw new Error(`${hostname} sent more than ${mostBytes / 1024 / 1024} MB for a job.`);
        return JSON.parse(Buffer.from(response.body).toString('utf8')) as unknown;
      };
      const texts = new Map<string, string>();
      const gone = new Set<string>();
      const problems: string[] = [];
      const waiting = [...new Set(urls)];
      const worker = async () => {
        for (let url = waiting.shift(); url && !signal.aborted; url = waiting.shift()) {
          const source = jobSource(url);
          if (!source) continue;
          try {
            if (!boards.has(source.address)) boards.set(source.address, board(source.address));
            const body = await boards.get(source.address);
            const parts = body === null ? null : source.text(body);
            const found = parts
              ?.filter((part): part is string => typeof part === 'string')
              .map((part) => plain(part))
              .join('\n')
              .trim();
            if (found) texts.set(url, found);
            else if (!parts) gone.add(url);
          } catch (error) {
            problems.push(error instanceof Error ? error.message : String(error));
          }
        }
      };
      await Promise.all(Array.from({ length: 4 }, worker));
      return { texts, gone, problems };
    },
  };
}
