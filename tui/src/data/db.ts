import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ProcessingJob, JobStage, VideoRendition, JobLog } from './types.js';

let cachedDb: DatabaseSync | null = null;
let cachedDbPath = '';
let lastDbError: string | null = null;

/** A literal ~/... (quoted CLI arg, env var, or direct caller) never
 * expands in Node — resolve it here at the point of use so no caller can
 * silently open a nonexistent database and render an empty universe. */
export function resolveDbPath(dbPath: string): string {
  if (dbPath === '~') return os.homedir();
  if (dbPath.startsWith('~/')) return path.join(os.homedir(), dbPath.slice(2));
  return dbPath;
}

export function clearDbError(): void {
  lastDbError = null;
}

export function getLastDbError(): string | null {
  return lastDbError;
}

function noteDbError(context: string, err: unknown): void {
  const detail = err instanceof Error ? err.message : String(err);
  lastDbError = `${context}: ${detail.slice(0, 160)}`;
}

export function getDb(dbPath: string): DatabaseSync | null {
  dbPath = resolveDbPath(dbPath);
  if (!fs.existsSync(dbPath)) {
    lastDbError = `database file missing: ${dbPath}`;
    return null;
  }
  if (cachedDb && cachedDbPath === dbPath) {
    return cachedDb;
  }
  try {
    cachedDb = new DatabaseSync(dbPath, { readOnly: true });
    cachedDbPath = dbPath;
    return cachedDb;
  } catch (err) {
    noteDbError('open', err);
    return null;
  }
}

export function fetchJobs(dbPath: string): ProcessingJob[] {
  const db = getDb(dbPath);
  if (!db) return [];
  try {
    const rows = db.prepare(`
      SELECT j.id, j.asset_id, j.asset_version_id, j.status, j.current_stage,
             j.progress_percent, j.eta_seconds, j.error_message, j.claimed_by,
             CASE WHEN j.status = 'RUNNING' AND length(j.claimed_by) > 0
                    AND julianday(j.lease_expires_at) > julianday('now')
                  THEN 1 ELSE 0 END AS lease_active,
             j.created_at, j.updated_at, a.title AS title,
             (SELECT SUM(
                CASE 
                  WHEN s.started_at IS NOT NULL AND s.finished_at IS NOT NULL 
                    THEN MAX(0, CAST(strftime('%s', s.finished_at) AS INT) - CAST(strftime('%s', s.started_at) AS INT))
                  WHEN s.started_at IS NOT NULL AND s.status = 'RUNNING' 
                    THEN MAX(0, CAST(strftime('%s', 'now') AS INT) - CAST(strftime('%s', s.started_at) AS INT))
                  ELSE 0 
                END
             ) FROM job_stages s WHERE s.job_id = j.id) AS stage_elapsed_seconds
      FROM processing_jobs j
      LEFT JOIN assets a ON a.id = j.asset_id
      ORDER BY j.updated_at DESC
    `).all() as unknown as ProcessingJob[];
    return rows;
  } catch (err) {
    noteDbError('query', err);
    return [];
  }
}

export function fetchJobStages(dbPath: string, jobId: string): JobStage[] {
  const db = getDb(dbPath);
  if (!db) return [];
  try {
    const rows = db.prepare(`
      SELECT stage, status, progress_percent, started_at, finished_at, error_message,
             CASE 
               WHEN started_at IS NOT NULL AND finished_at IS NOT NULL 
                 THEN MAX(0, CAST(strftime('%s', finished_at) AS INT) - CAST(strftime('%s', started_at) AS INT))
               WHEN started_at IS NOT NULL AND status = 'RUNNING' 
                 THEN MAX(0, CAST(strftime('%s', 'now') AS INT) - CAST(strftime('%s', started_at) AS INT))
               ELSE NULL 
             END AS duration_seconds
      FROM job_stages
      WHERE job_id = ?
      ORDER BY rowid ASC
    `).all(jobId) as unknown as JobStage[];
    return rows;
  } catch (err) {
    noteDbError('query', err);
    return [];
  }
}

export function fetchRenditions(dbPath: string, assetVersionId: string | null): VideoRendition[] {
  if (!assetVersionId) return [];
  const db = getDb(dbPath);
  if (!db) return [];
  try {
    const rows = db.prepare(`
      SELECT id, asset_version_id, codec, width, height, fps, bitrate_bps,
             average_bitrate_bps, peak_bitrate_bps, hdr_format, dolby_vision_profile,
             pixel_format, path, ready
      FROM video_renditions
      WHERE asset_version_id = ?
      ORDER BY codec, height, width
    `).all(assetVersionId) as unknown as VideoRendition[];
    return rows;
  } catch (err) {
    noteDbError('query', err);
    return [];
  }
}

export function fetchRecentLogs(dbPath: string, jobId: string, limit = 150): JobLog[] {
  const db = getDb(dbPath);
  if (!db) return [];
  try {
    const rows = db.prepare(`
      SELECT id, job_id, stage, level, message, payload_json, created_at
      FROM job_logs
      WHERE job_id = ?
      ORDER BY id DESC
      LIMIT ?
    `).all(jobId, limit) as unknown as JobLog[];
    return rows.reverse();
  } catch (err) {
    noteDbError('query', err);
    return [];
  }
}

export function fetchCounts(dbPath: string) {
  const result = {
    totalJobs: 0,
    runningJobs: 0,
    completedJobs: 0,
    failedJobs: 0,
    queuedJobs: 0,
    totalTitles: 0,
  };
  const db = getDb(dbPath);
  if (!db) return result;
  try {
    const rows = db.prepare(`
      SELECT status, COUNT(*) AS count
      FROM processing_jobs
      GROUP BY status
    `).all() as unknown as { status: string; count: number }[];
    for (const r of rows) {
      result.totalJobs += Number(r.count);
      if (r.status === 'RUNNING') result.runningJobs = Number(r.count);
      else if (r.status === 'COMPLETED') result.completedJobs = Number(r.count);
      else if (r.status === 'FAILED') result.failedJobs = Number(r.count);
      else if (r.status === 'QUEUED') result.queuedJobs = Number(r.count);
    }
  } catch (err) {
    noteDbError('query', err);
    // fallback
  }

  try {
    const row = db.prepare(`SELECT COUNT(*) AS count FROM assets`).get() as unknown as { count: number };
    if (row) result.totalTitles = Number(row.count);
  } catch (err) {
    noteDbError('query', err);
    // fallback
  }

  return result;
}

export function fetchAssets(dbPath: string): { id: string; title: string }[] {
  const db = getDb(dbPath);
  if (!db) return [];
  try {
    return db.prepare(`SELECT id, title FROM assets ORDER BY title ASC`).all() as unknown as { id: string; title: string }[];
  } catch (err) {
    noteDbError('query', err);
    return [];
  }
}
