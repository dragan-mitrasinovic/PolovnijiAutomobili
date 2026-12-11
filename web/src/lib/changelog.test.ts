import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHANGELOG, LATEST, releasesSince } from './changelog';
import { compareVersions } from './version';

describe('changelog', () => {
  it('matches package.json and CHANGELOG.md', () => {
    const { version } = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')) as { version: string };
    expect(LATEST.version).toBe(version);
    const md = readFileSync(new URL('../../../CHANGELOG.md', import.meta.url), 'utf8');
    for (const r of CHANGELOG) expect(md).toContain(`## [${r.version}] - ${r.date}`);
  });

  it('is newest first and lists only newer releases', () => {
    for (let i = 1; i < CHANGELOG.length; i++) expect(compareVersions(CHANGELOG[i - 1]!.version, CHANGELOG[i]!.version)).toBeGreaterThan(0);
    expect(releasesSince(null)).toEqual([]);
    expect(releasesSince(LATEST.version)).toEqual([]);
    expect(compareVersions('1.10.0', '1.9.2')).toBeGreaterThan(0);
  });
});
