import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import type { ImageMeta } from '../contract.js';

export type ExportSnapshot = { title: string; markdown: string; images: ImageMeta[] };
type Status = 'queued' | 'rendering' | 'ready' | 'failed';
export type Job = {
  id: string;
  status: Status;
  snapshot: string;
  result: string | null;
  error: string | null;
};

const LEASE_MS = 90_000;
const MAX_CLAIMS = 3;

type JobSummary = Pick<Job, 'id' | 'status' | 'error'> & { title: string };

export function createExportQueue(db: Database.Database, dataDirectory: string) {
  const directory = join(dataDirectory, 'exports');
  mkdirSync(directory, { recursive: true });
  const folder = (id: string) => join(directory, id);

  db.exec(`
    CREATE TABLE IF NOT EXISTS export_jobs (
      id TEXT PRIMARY KEY,
      status TEXT NOT NULL CHECK (status IN ('queued', 'rendering', 'ready', 'failed')),
      snapshot TEXT NOT NULL,
      result TEXT,
      error TEXT,
      attempt INTEGER NOT NULL DEFAULT 0,
      claim_token TEXT,
      lease_until INTEGER,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS export_jobs_status_created ON export_jobs (status, created_at);
  `);

  const get = db.prepare<[string], Job>('SELECT id, status, snapshot, result, error FROM export_jobs WHERE id = ?');
  const list = db.prepare<[], JobSummary>(`
    SELECT id, status, error, json_extract(snapshot, '$.title') AS title
    FROM export_jobs ORDER BY created_at DESC, rowid DESC LIMIT 30
  `);
  const insert = db.prepare<[string, string, number]>(`
    INSERT INTO export_jobs (id, status, snapshot, created_at) VALUES (?, 'queued', ?, ?)
  `);
  const expire = db.prepare<{ now: number; max: number }>(`
    UPDATE export_jobs SET status = 'failed', error = 'The worker stopped while rendering.', claim_token = NULL, lease_until = NULL
    WHERE status = 'rendering' AND lease_until <= @now AND attempt >= @max
  `);
  const next = db.prepare<[number], Pick<Job, 'id' | 'snapshot'>>(`
    SELECT id, snapshot FROM export_jobs WHERE status = 'queued' OR (status = 'rendering' AND lease_until <= ?)
    ORDER BY created_at, rowid LIMIT 1
  `);
  const hasWork = db.prepare<[number]>(`
    SELECT 1 FROM export_jobs WHERE status = 'queued' OR (status = 'rendering' AND lease_until <= ?) LIMIT 1
  `);
  const acquire = db.prepare<[string, number, string]>(`
    UPDATE export_jobs SET status = 'rendering', attempt = attempt + 1, claim_token = ?, lease_until = ? WHERE id = ?
  `);
  const ownsJob = `id = @id AND status = 'rendering' AND claim_token = @token AND lease_until > @now`;
  const renew = db.prepare<{ id: string; token: string; now: number; until: number }>(`
    UPDATE export_jobs SET lease_until = @until WHERE ${ownsJob}
  `);
  const complete = db.prepare<{ id: string; token: string; now: number; result: string }>(`
    UPDATE export_jobs SET status = 'ready', result = @result, claim_token = NULL, lease_until = NULL WHERE ${ownsJob}
  `);
  const fail = db.prepare<{ id: string; token: string; now: number; error: string }>(`
    UPDATE export_jobs SET status = 'failed', error = @error, claim_token = NULL, lease_until = NULL WHERE ${ownsJob}
  `);
  const release = db.prepare<{ id: string; token: string; now: number }>(`
    UPDATE export_jobs SET status = 'queued', attempt = attempt - 1, claim_token = NULL, lease_until = NULL WHERE ${ownsJob}
  `);
  const retry = db.prepare<[string], Job>(`
    UPDATE export_jobs SET status = 'queued', error = NULL, attempt = 0
    WHERE id = ? AND status = 'failed' RETURNING id, status, snapshot, result, error
  `);

  // Snapshot creation uses the same write lock, so recovery sees only committed snapshots.
  db.transaction(() => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory() && /^exp_[\da-f-]{36}$/.test(entry.name) && !get.get(entry.name)) {
        rmSync(folder(entry.name), { recursive: true, force: true });
      }
    }
  }).immediate();

  const claim = db.transaction((now: number) => {
    expire.run({ now, max: MAX_CLAIMS });
    const job = next.get(now);
    if (!job) return undefined;
    const token = randomUUID();
    acquire.run(token, now + LEASE_MS, job.id);
    return { id: job.id, token, snapshot: JSON.parse(job.snapshot) as ExportSnapshot };
  });

  return {
    folder,
    enqueue(id: string, snapshot: ExportSnapshot): Job {
      const serialized = JSON.stringify(snapshot);
      insert.run(id, serialized, Date.now());
      return { id, status: 'queued', snapshot: serialized, result: null, error: null };
    },
    get: (id: string) => get.get(id),
    list: () => list.all(),
    retry: (id: string) => retry.get(id),
    claim: (now = Date.now()) => hasWork.get(now) ? claim.immediate(now) : undefined,
    renew: (id: string, token: string, now = Date.now()) => renew.run({ id, token, now, until: now + LEASE_MS }).changes === 1,
    complete: (id: string, token: string, now = Date.now()) => complete.run({ id, token, now, result: `${token}.pdf` }).changes === 1,
    fail: (id: string, token: string, error: string, now = Date.now()) => fail.run({ id, token, error, now }).changes === 1,
    release: (id: string, token: string, now = Date.now()) => release.run({ id, token, now }).changes === 1,
  };
}
