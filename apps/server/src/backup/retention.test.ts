import { describe, expect, it } from 'vitest';
import {
  backupInstance,
  backupsToDelete,
  fromThisInstance,
  KEEP_DAILY,
  KEEP_MONTHLY,
  KEEP_WEEKLY,
  ourBackupTime,
  ownBackups,
} from './retention';

const name = (iso: string, prefix = 'rekindly') =>
  `${prefix}-${iso.replace(/:/g, '-').replace(/\.\d+Z$/, 'Z')}.backup`;

/** One backup per day at 03:00 UTC, `days` days back from 2026-12-17. */
const daily = (days: number) =>
  Array.from({ length: days }, (_, i) => {
    const d = new Date(Date.UTC(2026, 11, 17 - i, 3, 0, 0));
    return name(d.toISOString());
  });

describe('backup retention (7 daily, 4 weekly, 6 monthly)', () => {
  it('is 7/4/6', () => {
    expect([KEEP_DAILY, KEEP_WEEKLY, KEEP_MONTHLY]).toEqual([7, 4, 6]);
  });

  it('keeps everything while there are only a few', () => {
    expect(backupsToDelete(daily(7))).toEqual([]);
  });

  it('keeps the newest of each of the last 7 days, 4 weeks and 6 months', () => {
    const all = daily(400);
    const kept = new Set(all.filter((n) => !backupsToDelete(all).includes(n)));
    // The last 7 days.
    for (const n of all.slice(0, 7)) expect(kept.has(n), n).toBe(true);
    // The newest of each of the 4 most recent calendar weeks (ISO weeks, Monday first):
    // 2026-12-14 (week 51), 12-07, 11-30, 11-23 are Mondays; the newest in a week is its last day.
    expect(kept.has(name('2026-12-13T03:00:00Z'))).toBe(true); // Sunday of week 50
    expect(kept.has(name('2026-12-06T03:00:00Z'))).toBe(true); // week 49
    expect(kept.has(name('2026-11-29T03:00:00Z'))).toBe(true); // week 48
    // The newest of the last 6 months: Dec (the current one), Nov 30, Oct 31, Sep 30, Aug 31, Jul 31.
    for (const day of ['2026-11-30', '2026-10-31', '2026-09-30', '2026-08-31', '2026-07-31']) {
      expect(kept.has(name(`${day}T03:00:00Z`)), day).toBe(true);
    }
    // Older than that, and not the newest of a kept period, is gone.
    expect(kept.has(name('2026-06-30T03:00:00Z'))).toBe(false);
    expect(kept.has(name('2026-11-15T03:00:00Z'))).toBe(false);
    expect(kept.size).toBeLessThan(25);
  });

  it('counts periods that have backups, not calendar days (a gap does not shrink it)', () => {
    // Ten backups, one a month: the last six months stay, older ones go.
    const monthly = Array.from({ length: 10 }, (_, i) =>
      name(new Date(Date.UTC(2026, 11 - i, 5, 3, 0, 0)).toISOString()),
    );
    const gone = backupsToDelete(monthly);
    // The four newest are also the newest of the weeks/days; with one per month, the
    // monthly rule keeps six and the daily rule keeps seven (all ten are on different days).
    expect(monthly.filter((n) => !gone.includes(n))).toHaveLength(7);
  });

  it('never returns anything that is not one of our backup files', () => {
    const ours = daily(30);
    const foreign = [
      'notes.txt',
      'rekindly-connection-test.txt',
      'rekindly-2026-12-01T03-00-00Z.backup.bak',
      'other-2026-01-01T03-00-00Z.backup',
      'rekindly-latest.backup',
      'dir/rekindly-2026-01-01T03-00-00Z.backup',
      '../rekindly-2026-01-01T03-00-00Z.backup',
    ];
    const gone = backupsToDelete([...foreign, ...ours]);
    expect(gone.filter((n) => foreign.includes(n))).toEqual([]);
    expect(gone.length).toBeGreaterThan(0);
  });

  it('treats backups from before the rename like our own', () => {
    const old = name('2025-01-01T03:00:00Z', 'personengedaechtnis');
    // More than six months of newer backups, so this one is outside every period.
    const gone = backupsToDelete([old, ...daily(300)]);
    expect(gone).toContain(old);
  });

  it('keeps the newest backup whatever its age', () => {
    const only = [name('2020-01-01T03:00:00Z')];
    expect(backupsToDelete(only)).toEqual([]);
  });
});

describe('instance ids in backup names (0.3.10)', () => {
  const id = 'a1b2c3d4e5f6';
  const mine = `rekindly-2026-12-01T03-00-00Z-${id}.backup`;
  const other = 'rekindly-2026-12-01T03-00-00Z-ffffffffffff.backup';
  const old = 'rekindly-2026-11-01T03-00-00Z.backup';

  it('reads the id, also from names without one', () => {
    expect(backupInstance(mine)).toBe(id);
    expect(backupInstance(old)).toBeNull();
    expect(backupInstance('rekindly-2026-12-01T03-00-00Z-xyz.backup')).toBeUndefined();
    expect(ourBackupTime(mine)).toEqual(new Date('2026-12-01T03:00:00Z'));
  });

  it('owns its own files, and old names only with seven own days and no other instance', () => {
    const files = (names: string[]) => names.map((name) => ({ name }));
    const ownDays = Array.from(
      { length: 7 },
      (_, i) => `rekindly-2026-12-0${i + 1}T03-00-00Z-${id}.backup`,
    );
    // One own day: the old name is not ours yet.
    expect(ownBackups(files([mine, old]), id).map((f) => f.name)).toEqual([mine]);
    // Seven own days: it is.
    expect(ownBackups(files([...ownDays, old]), id).map((f) => f.name)).toEqual([...ownDays, old]);
    // Seven own days, but another instance in the folder: it is not.
    expect(ownBackups(files([...ownDays, old, other]), id).map((f) => f.name)).toEqual(ownDays);
    expect(ownBackups(files([other]), id)).toEqual([]);
  });

  it('marks the backups of this instance only when several instances are listed', () => {
    const mark = fromThisInstance([{ name: mine }, { name: old }, { name: other }], id);
    expect([mark(mine), mark(old), mark(other)]).toEqual([true, null, false]);
    const alone = fromThisInstance([{ name: mine }, { name: old }], id);
    expect([alone(mine), alone(old)]).toEqual([null, null]);
  });

  it('never deletes what is protected, whatever its time stamp says; keeps the newest N', () => {
    const wrongClock = `rekindly-2020-05-05T03-00-00Z-${id}.backup`;
    expect(backupsToDelete([wrongClock, ...daily(30)], { protect: [wrongClock] })).not.toContain(
      wrongClock,
    );
    const all = daily(40);
    const gone = backupsToDelete(all, { keepNewest: 30 });
    expect(all.slice(0, 30).every((n) => !gone.includes(n))).toBe(true);
  });

  it('Z1: an empty file never takes the place of a day, week or month (and is left alone)', () => {
    const good = 'rekindly-2026-12-01T03-00-00Z.backup';
    const empty = 'rekindly-2026-12-01T10-00-00Z.backup';
    const older = 'rekindly-2026-11-30T03-00-00Z.backup';
    expect(backupsToDelete([good, empty, older], { empty: [empty] })).toEqual([]);
    // Without the information the newer file wins its day and the good one goes.
    expect(backupsToDelete([good, empty, older])).toEqual([good]);
    // Not the newest-N either.
    expect(backupsToDelete([good, empty], { keepNewest: 1, empty: [empty] })).toEqual([]);
    expect(backupsToDelete([good, empty, older], { keepNewest: 2, empty: [empty] })).toEqual([]);
  });
});
