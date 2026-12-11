import { existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import type { Store } from './db';

/** Copies right before a schema migration that are kept (the disk itself is backed up by the host). */
export const PREMIGRATION_KEEP = 2;
const PREMIGRATION_RE = /^premigration-v\d+-to-v\d+-.+\.db$/;
/** Daily copies written by 1.0.x; no longer made. */
const DAILY_RE = /^polovnijiautomobili-.+\.db$/;

/** A consistent snapshot taken right before a schema migration; only the newest few are kept. */
export function backupBeforeMigration(store: Store, dir: string, from: number, to: number, now = new Date()): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `premigration-v${from}-to-v${to}-${now.toISOString().replace(/[:.]/g, '-')}.db`);
  store.backupTo(file);
  const files = readdirSync(dir)
    .filter((f) => PREMIGRATION_RE.test(f))
    .sort();
  for (const old of files.slice(0, Math.max(0, files.length - PREMIGRATION_KEEP))) unlinkSync(join(dir, old));
  return file;
}

/** Deletes the daily copies older versions made; returns how many. */
export function removeDailyBackups(dir: string): number {
  if (!existsSync(dir)) return 0;
  const files = readdirSync(dir).filter((f) => DAILY_RE.test(f));
  for (const f of files) unlinkSync(join(dir, f));
  return files.length;
}
