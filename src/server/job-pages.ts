import type { Pool, PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { JobCareersPage } from '../shared/job-postings.ts';
import { isPublicHttpUrl } from '../shared/public-address.ts';
import { tenantHosts } from './job-apply.ts';
import { knownCompanyName, usableCompany } from './job-companies.ts';
import { atsBoard } from './job-mail.ts';
import { jobUrlKey, siteOf } from './job-urls.ts';
import { clean } from './jobs-parsers.ts';
import { failure, parse, type Query } from './jobs-shared.ts';

type PageRow = { id: string; url: string; company: string; enabled: boolean; revision: number };
export type NewCareersPage = { url: string; company?: string | undefined };

function careersAddress(raw: string) {
  const text = raw.trim();
  const checked = isPublicHttpUrl(/^[a-z][a-z\d+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  if (!checked.ok)
    throw failure(
      `Enter the address of a public careers page, such as https://example.com/careers. ${checked.reason}`,
    );
  if (/(?:^|\.)(?:linkedin\.com|lnkd\.in)$/.test(checked.host))
    throw failure("Nod never opens LinkedIn. Add the company's own careers page instead.");
  return checked.url.href;
}

function companyIn(url: string) {
  const host = new URL(url).hostname.toLowerCase();
  const slug =
    atsBoard(url)?.split(':')[1] ??
    (tenantHosts.some((suffix) => host.endsWith(suffix))
      ? host.split('.')[0]!.replace(/^(?:careers|jobs)-/, '')
      : siteOf(url).split('.')[0]!);
  return slug
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) => word[0]!.toUpperCase() + word.slice(1))
    .join(' ');
}

export function createCareersPages(options: { pool: Pool; ownerId: string }) {
  const { ownerId } = options;

  async function list(client: Query): Promise<JobCareersPage[]> {
    return (
      await client.query<PageRow>(
        `SELECT id,url,company,enabled,revision FROM job_career_pages WHERE owner_id=$1
         ORDER BY lower(company),created_at,id`,
        [ownerId],
      )
    ).rows;
  }

  async function add(client: Query, page: NewCareersPage) {
    const url = careersAddress(page.url);
    const given = clean(page.company ?? '', 160);
    const name = given || companyIn(url);
    const key = usableCompany(name);
    if (!key)
      throw failure(
        given
          ? `"${given}" isn't a company name Nod can use. Enter the real one.`
          : "Nod can't tell the company from this address. Enter its name too.",
      );
    const { rowCount } = await client.query(
      `INSERT INTO job_career_pages(id,owner_id,url,url_key,company,company_key) VALUES($1,$2,$3,$4,$5,$6)
       ON CONFLICT (owner_id,url_key) DO UPDATE SET enabled=true,revision=job_career_pages.revision+1,updated_at=now()
         WHERE NOT job_career_pages.enabled`,
      [
        randomUUID(),
        ownerId,
        url,
        jobUrlKey(url),
        given || ((await knownCompanyName(client, ownerId, name)) ?? name),
        key,
      ],
    );
    return Boolean(rowCount);
  }

  async function change(client: Query, id: string, enabled: boolean, revision: number) {
    const { rowCount } = await client.query(
      `UPDATE job_career_pages SET enabled=$3,revision=revision+1,updated_at=now()
       WHERE owner_id=$1 AND id=$2 AND revision=$4`,
      [ownerId, parse(z.uuid(), id, 'The careers page id'), enabled, revision],
    );
    if (rowCount) return;
    if ((await list(client)).some((entry) => entry.id === id))
      throw failure(
        'This page changed since you opened the Sources tab. Reload it, then make your change again.',
        409,
      );
    throw failure('That page is not on your list.', 404);
  }

  async function remove(client: PoolClient, id: string) {
    const { rowCount } = await client.query(
      'DELETE FROM job_career_pages WHERE owner_id=$1 AND id=$2',
      [ownerId, parse(z.uuid(), id, 'The careers page id')],
    );
    if (!rowCount) throw failure('That page is not on your list.', 404);
  }

  async function removeAddress(client: Query, raw: string) {
    const { rowCount } = await client.query(
      'DELETE FROM job_career_pages WHERE owner_id=$1 AND url_key=$2',
      [ownerId, jobUrlKey(careersAddress(raw))],
    );
    return Boolean(rowCount);
  }

  return { list, add, change, remove, removeAddress };
}

export type CareersPages = ReturnType<typeof createCareersPages>;
