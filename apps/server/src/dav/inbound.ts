import { and, eq, isNull, sql } from 'drizzle-orm';
import { personDateLabel, personDisplayName } from '@app/shared';
import type { Db } from '../db/client';
import {
  addresses,
  affiliations,
  contactPoints,
  davExtras,
  files,
  organizations,
  people,
  personDates,
} from '../db/schema';
import { createEntry } from '../entries/service';
import { removeFile, storePhoto, trashPhoto } from '../files/service';
import { notDeleted, nowIso } from '../lib/sql';
import { OrgIndex } from '../organizations';
import { mainAffiliation } from '../people/service';
import { touchPerson } from '../people/refs';
import {
  type CardAddress,
  type CardDate,
  type CardPoint,
  type ParsedCard,
  parseVcard,
} from './vcard';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { getNameFormat } from '../settings/service';

type Locale = 'en' | 'de';

const TEXT: Record<Locale, Record<string, string>> = {
  en: {
    created: 'Added via sync',
    changed: 'Changed via sync',
    name: 'Name changed',
    nickname: 'Nickname changed',
    birthday: 'Birthday changed',
    summary: '“Who is this” changed',
    photo: 'Photo changed',
    phone: 'Phone',
    email: 'Email',
    url: 'Website',
    messenger: 'Messenger',
    social: 'Social profile',
    address: 'Address',
    added: '{{what}} added: {{value}}',
    removed: '{{what}} moved to the trash: {{value}}',
    fromTo: '{{what}}: {{from}} → {{to}}',
    organization: 'Organization: {{value}}',
    role: 'Role changed',
    orgKept: 'Organization removed on the device; kept here: {{value}}',
    birthdayKept: 'Birthday from the device not readable (“{{value}}”); kept here: {{kept}}',
    birthdayUnreadable: 'Birthday from the device not readable: {{value}}',
  },
  de: {
    created: 'Über Sync angelegt',
    changed: 'Über Sync geändert',
    name: 'Name geändert',
    nickname: 'Spitzname geändert',
    birthday: 'Geburtstag geändert',
    summary: '„Wer ist das“ geändert',
    photo: 'Foto geändert',
    phone: 'Telefon',
    email: 'E-Mail',
    url: 'Website',
    messenger: 'Messenger',
    social: 'Soziales Profil',
    address: 'Adresse',
    added: '{{what}} hinzugefügt: {{value}}',
    removed: '{{what}} in den Papierkorb: {{value}}',
    fromTo: '{{what}}: {{from}} → {{to}}',
    organization: 'Organisation: {{value}}',
    role: 'Rolle geändert',
    orgKept: 'Organisation am Gerät entfernt, hier behalten: {{value}}',
    birthdayKept: 'Geburtstag vom Gerät nicht lesbar („{{value}}“), hier behalten: {{kept}}',
    birthdayUnreadable: 'Geburtstag vom Gerät nicht lesbar: {{value}}',
  },
};

const fill = (template: string, values: Record<string, string>) =>
  template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => values[key] ?? '');

const EMPTY = '—';

/** `--03-12` / `1980-03-12` as people read it in the locale, e.g. “March 12, 1980”. */
export function birthdayText(value: string | null | undefined, locale: Locale): string {
  if (!value) return EMPTY;
  const yearless = value.startsWith('--');
  const date = new Date(`${yearless ? '2000' : value.slice(0, 4)}-${value.slice(-5)}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale === 'de' ? 'de-DE' : 'en-US', {
    timeZone: 'UTC',
    ...(locale === 'de' ? { day: '2-digit', month: '2-digit' } : { day: 'numeric', month: 'long' }),
    ...(yearless ? {} : { year: 'numeric' }),
  }).format(date);
}

/** “Changed: old → new”, so a value overwritten by a sync can be found again. */
const fromTo = (t: Record<string, string>, what: string, from: string | null, to: string | null) =>
  fill(t.fromTo!, { what, from: from?.trim() || EMPTY, to: to?.trim() || EMPTY });

export const pointKey = (p: { kind: string; value: string }) =>
  `${p.kind}|${p.kind === 'phone' ? p.value.replace(/[^\d+]/g, '') : p.value.trim().toLowerCase()}`;

export const addressKey = (a: Omit<CardAddress, 'label'>) =>
  [a.street, a.zip, a.city, a.region, a.country]
    .map((p) => (p ?? '').trim().toLowerCase())
    .join('|');

export const dateKey = (d: CardDate) => `${d.kind}|${(d.label ?? '').toLowerCase()}|${d.date}`;

const addressText = (a: Omit<CardAddress, 'label'>) =>
  [a.street, [a.zip, a.city].filter(Boolean).join(' '), a.region, a.country]
    .filter((p) => p?.trim())
    .join(', ');

/**
 * Finds or creates the organization path (top-level first) in the space;
 * `onCreate` hears about every organization that had to be created.
 */
export function ensureOrganizationPath(
  db: Db,
  spaceId: string,
  names: string[],
  onCreate?: (id: string) => void,
): string {
  let parentId: string | null = null;
  for (const [index, name] of names.entries()) {
    const candidates = db
      .select()
      .from(organizations)
      .where(
        and(
          eq(organizations.spaceId, spaceId),
          notDeleted(organizations),
          sql`lower(${organizations.name}) = lower(${name})`,
        ),
      )
      .all();
    const match: (typeof candidates)[number] | undefined =
      candidates.find((o) => o.parentId === parentId) ?? (index === 0 ? candidates[0] : undefined);
    if (match) parentId = match.id;
    else {
      parentId = db
        .insert(organizations)
        .values({ spaceId, name, parentId, kind: index === 0 ? 'company' : null })
        .returning()
        .get().id;
      onCreate?.(parentId);
    }
  }
  return parentId!;
}

async function samePhoto(db: Db, dataDir: string, fileId: string | null, photo: Buffer) {
  if (!fileId) return false;
  const row = db.select().from(files).where(eq(files.id, fileId)).get();
  if (!row) return false;
  try {
    const stored = await readFile(join(dataDir, 'files', row.path));
    return (
      createHash('sha256').update(stored).digest('hex') ===
      createHash('sha256').update(photo).digest('hex')
    );
  } catch {
    return false;
  }
}

export interface ApplyOptions {
  /** Existing person, or undefined to create one in `spaceId`. */
  personId?: string;
  spaceId: string;
  card: ParsedCard;
  locale: Locale;
  dataDir: string;
  /** SHA-256 of the photo this client sent last time (see `dav_cards`). */
  knownPhotoHash?: string | null;
}

export const photoHash = (photo: Buffer) => createHash('sha256').update(photo).digest('hex');

/**
 * Merges a vCard from a client into the app. Defensive: removed contact details
 * go to the trash, organizations are never removed, an absent photo is kept.
 * Every change is logged as a timeline entry. Returns the person id.
 */
export async function applyCard(db: Db, options: ApplyOptions): Promise<string> {
  const { card, locale } = options;
  const t = TEXT[locale];
  const changes: string[] = [];

  // Names: something is always needed; company-only cards use the company.
  const names = {
    prefix: card.prefix,
    firstName: card.firstName,
    middleName: card.middleName,
    lastName: card.lastName,
    suffix: card.suffix,
  };
  if (!names.firstName && !names.lastName && !card.nickname) {
    names.firstName = card.organization.at(-1) ?? '?';
  }
  // The photo is stored first (it is async); everything else is one transaction,
  // so a failure never leaves a half-applied card behind.
  const before = options.personId
    ? db.select().from(people).where(eq(people.id, options.personId)).get()
    : undefined;
  // A birthday the app cannot read never removes the one it has.
  const birthday = card.unreadableBirthday ? (before?.birthday ?? null) : card.birthday;
  if (card.unreadableBirthday) {
    changes.push(
      before?.birthday
        ? fill(t.birthdayKept!, {
            value: card.unreadableBirthday,
            kept: birthdayText(before.birthday, locale),
          })
        : fill(t.birthdayUnreadable!, { value: card.unreadableBirthday }),
    );
  }
  const fields = {
    ...names,
    nickname: card.nickname,
    birthday,
    summary: card.note,
  };
  let newPhoto: { id: string } | null = null;
  if (
    card.photo &&
    photoHash(card.photo) !== options.knownPhotoHash &&
    !(await samePhoto(db, options.dataDir, before?.photoFileId ?? null, card.photo))
  ) {
    try {
      newPhoto = await storePhoto(db, options.dataDir, card.photo);
    } catch {
      // An unreadable photo must not lose the rest of the card.
    }
  }

  let id: string;
  try {
    id = db.transaction(() => {
      let personId = options.personId;
      const isNew = !personId;
      if (!personId) {
        personId = db
          .insert(people)
          .values({ spaceId: options.spaceId, ...fields })
          .returning()
          .get().id;
      } else {
        const current = db.select().from(people).where(eq(people.id, personId)).get()!;
        const nameChanged = (Object.keys(names) as (keyof typeof names)[]).some(
          (k) => (current[k] ?? null) !== (names[k] ?? null),
        );
        // The old value stays in the timeline entry, so it can be restored by hand.
        const noted = changes.length;
        const { displayOrder } = getNameFormat(db);
        const fullName = (n: Parameters<typeof personDisplayName>[0]) =>
          personDisplayName({ ...n, nickname: null }, displayOrder);
        if (nameChanged) changes.push(fromTo(t, t.name!, fullName(current), fullName(names)));
        if ((current.nickname ?? null) !== (card.nickname ?? null))
          changes.push(fromTo(t, t.nickname!, current.nickname, card.nickname));
        if ((current.birthday ?? null) !== (birthday ?? null))
          changes.push(
            fromTo(
              t,
              t.birthday!,
              birthdayText(current.birthday, locale),
              birthdayText(birthday, locale),
            ),
          );
        if ((current.summary ?? null) !== (card.note ?? null))
          changes.push(fromTo(t, t.summary!, current.summary, card.note));
        if (changes.length > noted) {
          db.update(people)
            .set({ ...fields, updatedAt: nowIso() })
            .where(eq(people.id, personId))
            .run();
        }
      }
      const person = db.select().from(people).where(eq(people.id, personId)).get()!;

      // Contact points: add new ones, trash removed ones, update labels.
      const livePoints = db
        .select()
        .from(contactPoints)
        .where(and(eq(contactPoints.personId, personId), notDeleted(contactPoints)))
        .all();
      const incoming = new Map<string, CardPoint>(card.points.map((p) => [pointKey(p), p]));
      for (const point of livePoints) {
        const match = incoming.get(pointKey(point));
        if (!match) {
          db.update(contactPoints)
            .set({ deletedAt: nowIso() })
            .where(eq(contactPoints.id, point.id))
            .run();
          if (!isNew) changes.push(fill(t.removed!, { what: t[point.kind]!, value: point.value }));
        } else if ((match.label ?? null) !== point.label || match.isPrimary !== point.isPrimary) {
          db.update(contactPoints)
            .set({ label: match.label, isPrimary: match.isPrimary })
            .where(eq(contactPoints.id, point.id))
            .run();
        }
        incoming.delete(pointKey(point));
      }
      let sort = livePoints.length;
      for (const point of incoming.values()) {
        db.insert(contactPoints)
          .values({ personId, ...point, sort: sort++ })
          .run();
        if (!isNew) changes.push(fill(t.added!, { what: t[point.kind]!, value: point.value }));
      }

      // Addresses, the same way.
      const livePlaces = db
        .select()
        .from(addresses)
        .where(and(eq(addresses.personId, personId), notDeleted(addresses)))
        .all();
      const incomingPlaces = new Map(card.addresses.map((a) => [addressKey(a), a]));
      for (const place of livePlaces) {
        const match = incomingPlaces.get(addressKey(place));
        if (!match) {
          db.update(addresses).set({ deletedAt: nowIso() }).where(eq(addresses.id, place.id)).run();
          if (!isNew)
            changes.push(fill(t.removed!, { what: t.address!, value: addressText(place) }));
        } else if ((match.label ?? null) !== place.label) {
          db.update(addresses).set({ label: match.label }).where(eq(addresses.id, place.id)).run();
        }
        incomingPlaces.delete(addressKey(place));
      }
      for (const place of incomingPlaces.values()) {
        db.insert(addresses)
          .values({ personId, ...place })
          .run();
        if (!isNew) changes.push(fill(t.added!, { what: t.address!, value: addressText(place) }));
      }

      // Recurring days, the same way.
      const liveDays = db
        .select()
        .from(personDates)
        .where(and(eq(personDates.personId, personId), notDeleted(personDates)))
        .all();
      const incomingDays = new Map(card.dates.map((d) => [dateKey(d), d]));
      // A day whose date changed on the phone is replaced; it keeps its reminder switch.
      const kindKey = (d: CardDate) => `${d.kind}|${(d.label ?? '').toLowerCase()}`;
      const removedRemind = new Map<string, boolean>();
      for (const day of liveDays) {
        if (!incomingDays.has(dateKey(day))) {
          removedRemind.set(kindKey(day), day.remind);
          db.update(personDates)
            .set({ deletedAt: nowIso() })
            .where(eq(personDates.id, day.id))
            .run();
          if (!isNew)
            changes.push(fill(t.removed!, { what: personDateLabel(day, locale), value: day.date }));
        }
        incomingDays.delete(dateKey(day));
      }
      for (const day of incomingDays.values()) {
        db.insert(personDates)
          .values({ personId, ...day, remind: removedRemind.get(kindKey(day)) ?? true })
          .run();
        if (!isNew)
          changes.push(fill(t.added!, { what: personDateLabel(day, locale), value: day.date }));
      }

      // Organization and role of the main affiliation.
      const orgs = OrgIndex.load(db);
      const links = db
        .select()
        .from(affiliations)
        .where(and(eq(affiliations.personId, personId), notDeleted(affiliations)))
        .all()
        .filter((a) => orgs.byId.has(a.organizationId));
      const main = mainAffiliation(links);
      const currentPath = main ? orgs.path(main.organizationId).map((o) => o.name) : [];
      const samePath =
        currentPath.length === card.organization.length &&
        currentPath.every((name, i) => name.toLowerCase() === card.organization[i]!.toLowerCase());
      if (card.organization.length && !samePath) {
        const orgId = ensureOrganizationPath(db, person.spaceId, card.organization);
        const existing = links.find((a) => a.organizationId === orgId && !a.endedOn);
        db.update(affiliations)
          .set({ isPrimary: false })
          .where(and(eq(affiliations.personId, personId), isNull(affiliations.deletedAt)))
          .run();
        if (existing) {
          db.update(affiliations)
            .set({ isPrimary: true, role: card.title })
            .where(eq(affiliations.id, existing.id))
            .run();
        } else {
          db.insert(affiliations)
            .values({ personId, organizationId: orgId, role: card.title, isPrimary: true })
            .run();
        }
        if (!isNew) changes.push(fill(t.organization!, { value: card.organization.join(' › ') }));
      } else if (main && samePath && (main.role ?? null) !== (card.title ?? null)) {
        db.update(affiliations).set({ role: card.title }).where(eq(affiliations.id, main.id)).run();
        changes.push(fromTo(t, t.role!, main.role, card.title));
      } else if (!card.organization.length && main && !isNew) {
        // Never delete an affiliation from a sync; the card shows it again.
        changes.push(fill(t.orgKept!, { value: currentPath.join(' › ') }));
      }

      if (newPhoto) {
        db.update(people).set({ photoFileId: newPhoto.id }).where(eq(people.id, personId)).run();
        if (!isNew) changes.push(t.photo!);
      }

      // Lines the app has no field for are written back unchanged.
      if (card.extraLines.length) {
        const lines = card.extraLines.join('\n');
        db.insert(davExtras)
          .values({ personId, lines })
          .onConflictDoUpdate({ target: davExtras.personId, set: { lines, updatedAt: nowIso() } })
          .run();
      } else {
        db.delete(davExtras).where(eq(davExtras.personId, personId)).run();
      }

      touchPerson(db, personId);
      if (isNew || changes.length) {
        createEntry(
          db,
          {
            kind: 'note',
            title: isNew ? t.created! : t.changed!,
            bodyMd: changes.length ? changes.map((c) => `- ${c}`).join('\n') : (t.created ?? ''),
            personIds: [personId],
          },
          'sync',
        );
      }
      return personId;
    });
  } catch (error) {
    if (newPhoto) await removeFile(db, options.dataDir, newPhoto.id);
    throw error;
  }
  // The photo the device replaced goes to the trash, like one replaced in the app.
  if (newPhoto && before?.photoFileId) trashPhoto(db, before.photoFileId, id);
  return id;
}

/**
 * Dates that address book clients sent before the app knew recurring days were kept
 * as unknown vCard lines. This turns them into recurring days of the person (once;
 * afterwards nothing is left to adopt). Returns the number of days added.
 */
export function adoptKeptDates(db: Db, locale: Locale): number {
  let added = 0;
  const rows = db
    .select()
    .from(davExtras)
    .where(sql`${davExtras.lines} like '%X-ABDATE%' or ${davExtras.lines} like '%ANNIVERSARY%'`)
    .all();
  for (const row of rows) {
    const parsed = parseVcard(`BEGIN:VCARD\n${row.lines}\nEND:VCARD`, { locale });
    if (!parsed.dates.length) continue;
    db.transaction(() => {
      const known = new Set(
        db
          .select()
          .from(personDates)
          .where(and(eq(personDates.personId, row.personId), notDeleted(personDates)))
          .all()
          .map(dateKey),
      );
      for (const day of parsed.dates) {
        if (known.has(dateKey(day))) continue;
        db.insert(personDates)
          .values({ personId: row.personId, ...day })
          .run();
        added++;
      }
      if (parsed.extraLines.length) {
        db.update(davExtras)
          .set({ lines: parsed.extraLines.join('\n'), updatedAt: nowIso() })
          .where(eq(davExtras.personId, row.personId))
          .run();
      } else db.delete(davExtras).where(eq(davExtras.personId, row.personId)).run();
    });
  }
  return added;
}
