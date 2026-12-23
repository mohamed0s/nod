import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import pg from 'pg';
import { from as copyFrom, to as copyTo } from 'pg-copy-streams';
import { create } from 'tar';
import { z } from 'zod';

const stateSchema = z.object({ password: z.string().min(1), ready: z.boolean() });
const indexSchema = z.object({
  version: z.literal(1),
  savedAt: z.string(),
  tables: z.array(
    z.object({
      name: z.string(),
      columns: z.array(z.string()).min(1),
      rows: z.number().int().nonnegative(),
      file: z.string().regex(/^\d{4}\.copy\.gz$/),
    }),
  ),
  sequences: z.array(z.object({ name: z.string(), value: z.string(), called: z.boolean() })),
});

const ownTables = `n.nspname NOT IN ('pg_catalog','information_schema') AND n.nspname NOT LIKE 'pg\\_%'
  AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid='pg_class'::regclass AND d.objid=c.oid AND d.deptype='e')`;

async function ownColumns(client: pg.Client) {
  const { rows } = await client.query<{ name: string; columns: string[] }>(
    `SELECT format('%I.%I',n.nspname,c.relname) AS name,
       array_agg(a.attname::text ORDER BY a.attnum) AS columns
     FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped AND a.attgenerated=''
     WHERE c.relkind='r' AND ${ownTables} GROUP BY 1 ORDER BY 1`,
  );
  return rows;
}

const columnList = (columns: string[]) =>
  columns.map((name) => pg.escapeIdentifier(name)).join(',');

function alive(pid: number) {
  if (!Number.isSafeInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export async function hostDatabase(root: string) {
  const text = await readFile(join(root, 'database', 'state.json'), 'utf8').catch(() => undefined);
  if (text === undefined) return undefined;
  const state = stateSchema.safeParse(JSON.parse(text));
  if (!state.success) throw new Error("The desktop database's settings could not be read.");
  if (!state.data.ready) return undefined;
  const lock = (
    await readFile(join(root, 'database', 'data', 'postmaster.pid'), 'utf8').catch(() => '')
  ).split('\n');
  const port = Number(lock[3]);
  return {
    url:
      alive(Number(lock[0])) && Number.isInteger(port) && port > 0
        ? `postgresql://nod:${encodeURIComponent(state.data.password)}@127.0.0.1:${port}/nod`
        : undefined,
  };
}

async function connected<T>(url: string, work: (client: pg.Client) => Promise<T>) {
  const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 10_000 });
  client.on('error', () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end().catch(() => {});
  }
}

export async function saveDatabase(url: string, folder: string) {
  return connected(url, async (client) => {
    await mkdir(folder, { recursive: true });
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const rows = await ownColumns(client);
    const tables: z.infer<typeof indexSchema>['tables'] = [];
    for (const [at, { name, columns }] of rows.entries()) {
      const file = `${String(at).padStart(4, '0')}.copy.gz`;
      const copy = client.query(copyTo(`COPY ${name} (${columnList(columns)}) TO STDOUT`));
      await pipeline(copy, createGzip(), createWriteStream(join(folder, file), { mode: 0o600 }));
      tables.push({ name, columns, rows: copy.rowCount ?? 0, file });
    }
    const sequences = [];
    for (const { name } of (
      await client.query<{ name: string }>(
        `SELECT format('%I.%I',schemaname,sequencename) AS name FROM pg_sequences
         WHERE schemaname NOT IN ('pg_catalog','information_schema') ORDER BY 1`,
      )
    ).rows) {
      const row = (
        await client.query<{ value: string; called: boolean }>(
          `SELECT last_value::text AS value,is_called AS called FROM ${name}`,
        )
      ).rows[0]!;
      sequences.push({ name, ...row });
    }
    await client.query('COMMIT');
    await writeFile(
      join(folder, 'index.json'),
      JSON.stringify({ version: 1, savedAt: new Date().toISOString(), tables, sequences }, null, 2),
      { mode: 0o600 },
    );
    return { tables: tables.length, rows: tables.reduce((total, table) => total + table.rows, 0) };
  });
}

export async function loadDatabase(url: string, folder: string) {
  const index = indexSchema.parse(JSON.parse(await readFile(join(folder, 'index.json'), 'utf8')));
  return connected(url, async (client) => {
    await client.query('BEGIN');
    await client.query('SET LOCAL session_replication_role=replica');
    const known = new Map(
      (await ownColumns(client)).map(({ name, columns }) => [name, new Set(columns)]),
    );
    const missing = index.tables.filter((table) => !known.has(table.name) && table.rows > 0);
    if (missing.length)
      throw new Error(
        `This Nod's database has no ${missing.map((table) => table.name).join(', ')}. Open the version of Nod that made the backup once, quit it, then load the backup.`,
      );
    const tables = index.tables.filter((table) => known.has(table.name));
    for (const { name, columns } of tables) {
      const unknown = columns.filter((column) => !known.get(name)!.has(column));
      if (unknown.length)
        throw new Error(
          `This Nod's ${name} has no ${unknown.join(', ')}, so nothing was restored.`,
        );
    }
    if (tables.length)
      await client.query(`TRUNCATE ${tables.map((table) => table.name).join(',')} CASCADE`);
    for (const { name, columns, rows, file } of tables) {
      const copy = client.query(copyFrom(`COPY ${name} (${columnList(columns)}) FROM STDIN`));
      await pipeline(createReadStream(join(folder, file)), createGunzip(), copy);
      if ((copy.rowCount ?? 0) !== rows)
        throw new Error(`${name} has ${copy.rowCount ?? 0} rows instead of ${rows}.`);
    }
    for (const { name, value, called } of index.sequences)
      if ((await client.query('SELECT to_regclass($1) AS id', [name])).rows[0]?.id)
        await client.query('SELECT setval($1::regclass,$2::bigint,$3)', [name, value, called]);
    await client.query('COMMIT');
    return { tables: tables.length, rows: tables.reduce((total, table) => total + table.rows, 0) };
  });
}

export async function saveHostDatabase(
  root: string,
  url: string | undefined,
  open: boolean,
  out: string,
  log: (line: string) => void,
) {
  if (url)
    try {
      const { tables, rows } = await saveDatabase(url, join(out, 'database'));
      log(`Saved the database (${tables} tables, ${rows} rows).`);
      return;
    } catch (error) {
      if (open || (error as NodeJS.ErrnoException).code !== 'ECONNREFUSED') throw error;
    }
  if (open)
    throw new Error("Nod's database is not running. Back up again once Nod has finished starting.");
  await create(
    {
      cwd: root,
      file: join(out, 'database.tgz'),
      gzip: true,
      portable: true,
      filter: (path) => !/postmaster\.(?:pid|opts)$|\.log(?:\.start)?$/.test(path),
    },
    ['database'],
  );
  log('Saved the database folder.');
}
