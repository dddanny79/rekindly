import { createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, isNotNull, isNull } from 'drizzle-orm';
import { Hono } from 'hono';
import {
  APP_NAME,
  type CalendarFeed,
  createCalendarFeedRequestSchema,
  updateCalendarFeedRequestSchema,
  personDateLabel,
  personDisplayName,
} from '@app/shared';
import { getAccountRow } from '../auth/account';
import type { Db } from '../db/client';
import { calendarFeeds, people, personDates } from '../db/schema';
import type { AppEnv, Deps } from '../env';
import { notFound } from '../lib/errors';
import { log } from '../lib/log';
import { notDeleted, nowIso } from '../lib/sql';
import { validate } from '../lib/validate';
import { relatedToFor } from '../people/related';
import { entriesInSpaces } from '../entries/service';
import { listReminders } from '../reminders/service';
import { getLiveSpace } from '../spaces/service';
import { type AllDayEvent, buildCalendar } from './ics';
import { getNameFormat } from '../settings/service';

type Row = typeof calendarFeeds.$inferSelect;

const hash = (token: string) => createHash('sha256').update(token).digest('hex');

const toFeed = (row: Row): CalendarFeed => ({
  id: row.id,
  name: row.name,
  spaceIds: row.spaceIds ?? null,
  birthdays: row.birthdays,
  includeBirthdays: row.birthdays !== 'none',
  includeDates: row.includeDates,
  createdAt: row.createdAt,
  lastUsedAt: row.lastUsedAt,
});

const TEXT = {
  en: { overdue: 'Overdue', birthday: 'Birthday', via: 'via', followUp: 'Follow-up' },
  de: { overdue: 'Überfällig', birthday: 'Geburtstag', via: 'über', followUp: 'Wiedervorlage' },
};

/** Today in the server's time zone (TZ), `YYYY-MM-DD`. */
function localToday() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

/**
 * The calendar of a feed: open follow-ups on their due date (overdue ones on
 * today, so they stay visible), optionally birthdays (all, or only of indirect
 * contacts, which CardDAV does not put on the phone) and the recurring days marked
 * for reminders (wedding anniversaries, memorial days …) as yearly events.
 */
export function feedCalendar(db: Db, feed: Row, origin: string): string {
  const locale = getAccountRow(db)?.locale === 'de' ? 'de' : 'en';
  const t = TEXT[locale];
  const { displayOrder } = getNameFormat(db);
  const today = localToday();
  const inSpaces = (spaceId: string | undefined) =>
    !feed.spaceIds || (!!spaceId && feed.spaceIds.includes(spaceId));
  /** “ (via X)”, but never the name of a person of a space this feed does not show. */
  const viaText = (via: { person: { displayName: string; spaceId: string } } | undefined) =>
    via && inSpaces(via.person.spaceId) ? ` (${t.via} ${via.person.displayName})` : '';
  const events: AllDayEvent[] = [];
  const reminderList = listReminders(db, { status: 'open' });

  // A follow-up of a person the feed covers is always in it (it is the user's own calendar).
  // If it was made from a note filed in a space the feed does not show, only a neutral line
  // appears: the title is often the start of that note.
  const noteInFeed = feed.spaceIds
    ? entriesInSpaces(
        db,
        reminderList.flatMap((r) => (r.entryId ? [r.entryId] : [])),
        feed.spaceIds,
      )
    : null;
  for (const r of reminderList) {
    if (!inSpaces(r.person?.spaceId)) continue;
    const hideTitle = !!r.entryId && !!noteInFeed && !noteInFeed.has(r.entryId);
    const overdue = r.dueOn < today;
    const who = r.person ? ` – ${r.person.displayName}` : '';
    events.push({
      uid: `reminder-${r.id}@${new URL(origin).host}`,
      date: overdue ? today : r.dueOn,
      summary: `${overdue ? `${t.overdue}: ` : ''}${hideTitle ? t.followUp : r.title}${who}`,
      description: `${t.followUp} · ${r.dueOn}`,
      url: r.person ? `${origin}/people/${r.person.id}` : undefined,
      updatedAt: nowIso(),
    });
  }

  if (feed.birthdays !== 'none') {
    const rows = db
      .select()
      .from(people)
      .where(
        and(
          notDeleted(people),
          isNull(people.archivedAt),
          isNotNull(people.birthday),
          feed.birthdays === 'indirect' ? eq(people.listed, false) : undefined,
        ),
      )
      .all()
      .filter((p) => inSpaces(p.spaceId));
    const related = relatedToFor(
      db,
      rows.filter((p) => !p.listed).map((p) => p.id),
    );
    for (const p of rows) {
      const birthday = p.birthday!;
      const via = related.get(p.id);
      // A fixed leap year for birthdays without a year (29 Feb stays valid).
      const date = birthday.startsWith('--') ? `2000${birthday.slice(1)}` : birthday;
      events.push({
        uid: `birthday-${p.id}@${new URL(origin).host}`,
        date,
        yearly: true,
        summary: `${t.birthday}: ${personDisplayName(p, displayOrder)}${viaText(via)}`,
        url: `${origin}/people/${p.id}`,
        updatedAt: p.updatedAt,
      });
    }
  }

  if (feed.includeDates) {
    const rows = db
      .select({ day: personDates, person: people })
      .from(personDates)
      .innerJoin(people, eq(people.id, personDates.personId))
      .where(
        and(
          notDeleted(personDates),
          eq(personDates.remind, true),
          notDeleted(people),
          isNull(people.archivedAt),
        ),
      )
      .all()
      .filter(({ person }) => inSpaces(person.spaceId));
    const related = relatedToFor(
      db,
      rows.filter(({ person }) => !person.listed).map(({ person }) => person.id),
    );
    for (const { day, person } of rows) {
      const via = related.get(person.id);
      events.push({
        uid: `date-${day.id}@${new URL(origin).host}`,
        date: day.date.startsWith('--') ? `2000${day.date.slice(1)}` : day.date,
        yearly: true,
        summary: `${personDateLabel(day, locale)}: ${personDisplayName(person, displayOrder)}${viaText(via)}`,
        url: `${origin}/people/${person.id}`,
        updatedAt: day.updatedAt,
      });
    }
  }
  return buildCalendar(`${APP_NAME} · ${feed.name}`, events);
}

export function calendarFeedRoutes({ db, config }: Deps) {
  return new Hono<AppEnv>()
    .get('/', (c) =>
      c.json({
        feeds: db
          .select()
          .from(calendarFeeds)
          .orderBy(desc(calendarFeeds.createdAt))
          .all()
          .map(toFeed),
      }),
    )
    .post('/', validate('json', createCalendarFeedRequestSchema), (c) => {
      const input = c.req.valid('json');
      const spaceIds = input.spaceIds ? [...new Set(input.spaceIds)] : null;
      spaceIds?.forEach((id) => getLiveSpace(db, id));
      const token = randomBytes(24).toString('base64url');
      const row = db
        .insert(calendarFeeds)
        .values({
          id: crypto.randomUUID(),
          name: input.name,
          tokenHash: hash(token),
          spaceIds,
          birthdays: input.birthdays ?? (input.includeBirthdays ? 'all' : 'none'),
          includeDates: input.includeDates,
        })
        .returning()
        .get();
      return c.json({ feed: toFeed(row), url: `${config.publicUrl.origin}/ics/${token}.ics` }, 201);
    })
    .patch('/:id', validate('json', updateCalendarFeedRequestSchema), (c) => {
      const input = c.req.valid('json');
      const spaceIds = input.spaceIds ? [...new Set(input.spaceIds)] : input.spaceIds;
      spaceIds?.forEach((id) => getLiveSpace(db, id));
      const patch = {
        name: input.name,
        spaceIds,
        birthdays: input.birthdays,
        includeDates: input.includeDates,
      };
      const byId = eq(calendarFeeds.id, c.req.param('id'));
      const row = Object.values(patch).some((v) => v !== undefined)
        ? db.update(calendarFeeds).set(patch).where(byId).returning().get()
        : db.select().from(calendarFeeds).where(byId).get();
      if (!row) throw notFound();
      return c.json({ feed: toFeed(row) });
    })
    .delete('/:id', (c) => {
      const res = db
        .delete(calendarFeeds)
        .where(eq(calendarFeeds.id, c.req.param('id')))
        .run();
      if (res.changes === 0) throw notFound();
      return c.body(null, 204);
    });
}

/** `GET /ics/<secret>.ics`: the subscription itself (no session, the link is the key). */
export function calendarSubscriptionRoutes({ db, config }: Deps) {
  return new Hono().get('/:file', (c) => {
    const file = c.req.param('file');
    const token = file.endsWith('.ics') ? file.slice(0, -4) : file;
    const feed = db
      .select()
      .from(calendarFeeds)
      .where(eq(calendarFeeds.tokenHash, hash(token)))
      .get();
    if (!feed) return c.text('Not Found', 404);
    if (!feed.lastUsedAt || Date.now() - Date.parse(feed.lastUsedAt) > 60_000) {
      db.update(calendarFeeds)
        .set({ lastUsedAt: nowIso() })
        .where(eq(calendarFeeds.id, feed.id))
        .run();
    }
    log.debug(`Calendar feed "${feed.name}" fetched`);
    return c.body(feedCalendar(db, feed, config.publicUrl.origin), 200, {
      'content-type': 'text/calendar; charset=utf-8',
      'cache-control': 'no-store',
    });
  });
}
