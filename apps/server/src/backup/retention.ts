/**
 * Which backups at a target are kept: the newest of each of the last 7 days, 4 weeks and
 * 6 months that have backups (like `borg prune --keep-daily 7 --keep-weekly 4
 * --keep-monthly 6`). Only files that are clearly ours are ever considered; anything else
 * in the folder or bucket is left alone.
 */
export const KEEP_DAILY = 7;
export const KEEP_WEEKLY = 4;
export const KEEP_MONTHLY = 6;

/**
 * `rekindly-2026-10-12T03-00-05Z-<instance id>.backup`, or the same with the name used
 * before the rename. The id (12 hex digits) says which instance made the file, so that
 * instances sharing a folder do not rotate each other's backups out; names from before
 * 0.3.10 have none.
 */
const OUR_BACKUP =
  /^(?:rekindly|personengedaechtnis)-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})Z(?:-([0-9a-f]{12}))?\.backup$/;

/** The instance id in a backup's name, `null` for names from before ids, `undefined` if not ours. */
export function backupInstance(name: string): string | null | undefined {
  const m = OUR_BACKUP.exec(name);
  return m ? (m[7] ?? null) : undefined;
}

/** Old names without an id are only touched once this instance has this many own days. */
const OWN_DAYS_BEFORE_OLD_NAMES = 7;

/**
 * The files this instance may compare with and rotate: those with its own id and — only
 * while no other instance's id is in the folder and this instance already has seven days
 * of backups with its own id — old names without one. When in doubt a file is not ours.
 */
export function ownBackups<T extends { name: string }>(files: T[], instance: string): T[] {
  const ids = files.map((f) => backupInstance(f.name));
  const foreign = ids.some((id) => !!id && id !== instance);
  const ownDays = new Set(
    files
      .filter((f) => backupInstance(f.name) === instance)
      .map((f) => ourBackupTime(f.name)?.toISOString().slice(0, 10)),
  );
  const claimOld = !foreign && ownDays.size >= OWN_DAYS_BEFORE_OLD_NAMES;
  return files.filter((f) => {
    const id = backupInstance(f.name);
    return id === instance || (id === null && claimOld);
  });
}

/**
 * For the list of backups: `true` = made by this instance, `false` = by another one,
 * `null` = unknown (old name) — or nothing to tell apart (only this instance is listed).
 */
export function fromThisInstance(files: { name: string }[], instance: string) {
  const several = files.some((f) => {
    const id = backupInstance(f.name);
    return !!id && id !== instance;
  });
  return (name: string): boolean | null => {
    const id = backupInstance(name);
    if (!several || !id) return null;
    return id === instance;
  };
}

/** The time stamp of one of our backups, else null. */
export function ourBackupTime(name: string): Date | null {
  const m = OUR_BACKUP.exec(name);
  if (!m) return null;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const date = new Date(Date.UTC(y, mo - 1, d, h, mi, s));
  return Number.isNaN(date.getTime()) ? null : date;
}

const day = (d: Date) => d.toISOString().slice(0, 10);
const month = (d: Date) => d.toISOString().slice(0, 7);
/** ISO week (Monday first): the year of its Thursday and the week number. */
function week(d: Date) {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const first = new Date(Date.UTC(t.getUTCFullYear(), 0, 1));
  const n = Math.ceil(((t.getTime() - first.getTime()) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${String(n).padStart(2, '0')}`;
}

export interface RetentionOptions {
  /** Never in the result (the backup just made), whatever its time stamp says. */
  protect?: string[];
  /** Also keep the newest N (a “keep N” setting from before 7/4/6). */
  keepNewest?: number;
  /** Files the target reports with 0 bytes: no backup, so they take no day, week or month. */
  empty?: string[];
}

/** The names to delete; everything that is not one of our backups is never in the list. */
export function backupsToDelete(names: string[], options: RetentionOptions = {}): string[] {
  const empty = new Set(options.empty ?? []);
  const ours = names
    .flatMap((name) => {
      const time = ourBackupTime(name);
      return time && !empty.has(name) ? [{ name, time }] : [];
    })
    .sort((a, b) => b.time.getTime() - a.time.getTime() || b.name.localeCompare(a.name));
  const keep = new Set<string>(options.protect ?? []);
  ours.slice(0, options.keepNewest ?? 0).forEach((b) => keep.add(b.name));
  const rules: [(d: Date) => string, number][] = [
    [day, KEEP_DAILY],
    [week, KEEP_WEEKLY],
    [month, KEEP_MONTHLY],
  ];
  for (const [period, count] of rules) {
    const seen = new Set<string>();
    for (const backup of ours) {
      const key = period(backup.time);
      if (seen.has(key)) continue;
      if (seen.size >= count) break;
      seen.add(key);
      keep.add(backup.name);
    }
  }
  return ours.filter((b) => !keep.has(b.name)).map((b) => b.name);
}
