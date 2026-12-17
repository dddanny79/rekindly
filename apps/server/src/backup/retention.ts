/**
 * Which backups at a target are kept: the newest of each of the last 7 days, 4 weeks and
 * 6 months that have backups (like `borg prune --keep-daily 7 --keep-weekly 4
 * --keep-monthly 6`). Only files that are clearly ours are ever considered; anything else
 * in the folder or bucket is left alone.
 */
export const KEEP_DAILY = 7;
export const KEEP_WEEKLY = 4;
export const KEEP_MONTHLY = 6;

/** `rekindly-2026-10-12T03-00-05Z.backup`, or the same with the name used before the rename. */
const OUR_BACKUP =
  /^(?:rekindly|personengedaechtnis)-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})Z\.backup$/;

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

/** The names to delete; everything that is not one of our backups is never in the list. */
export function backupsToDelete(names: string[]): string[] {
  const ours = names
    .flatMap((name) => {
      const time = ourBackupTime(name);
      return time ? [{ name, time }] : [];
    })
    .sort((a, b) => b.time.getTime() - a.time.getTime() || b.name.localeCompare(a.name));
  const keep = new Set<string>();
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
