import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createDb, forgetDeletedSearchWords, runMigrations } from './client';
import { calendarFeeds, people, relationshipTypes, spaces } from './schema';
import { seed } from './seed';
import { MIGRATIONS_DIR, migrationsBefore } from '../test/migrations';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'db-test-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function open() {
  const handle = createDb(dir);
  runMigrations(handle.db, MIGRATIONS_DIR);
  seed(handle.db);
  return handle;
}

const bindIfFunction = (target: object, prop: string | symbol) => {
  const value = Reflect.get(target, prop, target) as unknown;
  return typeof value === 'function' ? value.bind(target) : value;
};

describe('database', () => {
  it('uses WAL and enforces foreign keys', () => {
    const { db, sqlite } = open();
    expect(sqlite.pragma('journal_mode', { simple: true })).toBe('wal');
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(() => db.insert(people).values({ spaceId: 'missing', firstName: 'X' }).run()).toThrow(
      /FOREIGN KEY/,
    );
    sqlite.close();
  });

  it('overwrites deleted text, so it does not stay in the file', () => {
    const { sqlite } = open();
    sqlite.exec('create table scratch (note text)');
    sqlite.prepare('insert into scratch values (?)').run('Zzqdeleted note '.repeat(20));
    sqlite.prepare('delete from scratch').run();
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
    sqlite.close();
    expect(readFileSync(join(dir, 'app.sqlite')).includes('Zzqdeleted')).toBe(false);
  });

  it('a word removed from the search index does not stay in the file (0.3.7)', () => {
    const { sqlite } = open();
    const insert = sqlite.prepare(
      'insert into search_index (rowid, name, details, notes) values (?, ?, ?, ?)',
    );
    insert.run(9001, 'zzqfts word', '', '');
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
    sqlite.prepare('delete from search_index where rowid = ?').run(9001);
    sqlite.pragma('wal_checkpoint(TRUNCATE)');
    sqlite.close();
    expect(readFileSync(join(dir, 'app.sqlite')).includes('zzqfts')).toBe(false);
  });

  it('words already left behind by an earlier version are removed once, at the next start', () => {
    // An index as an older version left it: secure-delete never switched on.
    const old = createDb(dir);
    runMigrations(old.db, MIGRATIONS_DIR);
    // Recreated the way migration 0004 made it, i.e. without the option.
    const { sql: create } = old.sqlite
      .prepare(`select sql from sqlite_master where name = 'search_index'`)
      .get() as { sql: string };
    old.sqlite.exec('drop table search_index');
    old.sqlite.exec(create);
    old.sqlite
      .prepare('insert into search_index (rowid, name, details, notes) values (?, ?, ?, ?)')
      .run(9002, 'zzqold word', '', '');
    old.sqlite.pragma('wal_checkpoint(TRUNCATE)');
    old.sqlite.prepare('delete from search_index where rowid = ?').run(9002);
    old.sqlite.pragma('wal_checkpoint(TRUNCATE)');
    expect(readFileSync(join(dir, 'app.sqlite')).includes('zzqold')).toBe(true);
    old.sqlite.close();

    const next = createDb(dir);
    runMigrations(next.db, MIGRATIONS_DIR);
    next.sqlite.pragma('wal_checkpoint(TRUNCATE)');
    // The option is stored in the index itself: later starts do not optimize again.
    expect(
      next.sqlite.prepare(`select v from search_index_config where k = 'secure-delete'`).get(),
    ).toEqual({ v: 1 });
    next.sqlite.close();
    expect(readFileSync(join(dir, 'app.sqlite')).includes('zzqold')).toBe(false);
  });

  it('an interrupted or failing optimize is made up for at the next start (0.3.7)', () => {
    const old = createDb(dir);
    runMigrations(old.db, MIGRATIONS_DIR);
    const { sql: create } = old.sqlite
      .prepare(`select sql from sqlite_master where name = 'search_index'`)
      .get() as { sql: string };
    old.sqlite.exec('drop table search_index');
    old.sqlite.exec(create);
    const marker = () =>
      old.sqlite.prepare(`select v from search_index_config where k = 'secure-delete'`).get();
    expect(marker()).toBeUndefined();

    // optimize fails (a full disk, a crash): the start goes on, and the option is not
    // recorded as done, so the next start tries again.
    const real = old.sqlite.exec.bind(old.sqlite);
    const failing = new Proxy(old.sqlite, {
      get: (target, prop) =>
        prop === 'exec'
          ? (statement: string) => {
              if (statement.includes("'optimize'")) throw new Error('disk full');
              return real(statement);
            }
          : bindIfFunction(target, prop),
    });
    expect(() => forgetDeletedSearchWords(failing)).not.toThrow();
    expect(marker()).toBeUndefined();
    forgetDeletedSearchWords(old.sqlite);
    expect(marker()).toEqual({ v: 1 });
    old.sqlite.close();
  });

  it('creates all tables from the data model, including the FTS index', () => {
    const { db, sqlite } = open();
    const names = db
      .all<{ name: string }>(
        sql`select name from sqlite_master where type = 'table' and name not like 'sqlite_%' and name not like '%search_index_%' and name not like '__drizzle%'`,
      )
      .map((r) => r.name)
      .sort();
    expect(names).toEqual(
      [
        'account',
        'addresses',
        'api_tokens',
        'app_passwords',
        'calendar_feeds',
        'affiliations',
        'contact_import_items',
        'contact_imports',
        'contact_points',
        'duplicate_dismissals',
        'dav_cards',
        'dav_extras',
        'entries',
        'entry_people',
        'facts',
        'field_definitions',
        'field_values',
        'files',
        'organizations',
        'passkeys',
        'people',
        'person_tags',
        'person_dates',
        'person_views',
        'questions',
        'relationship_types',
        'relationships',
        'reminders',
        'search_documents',
        'search_index',
        'search_queue',
        'sessions',
        'settings',
        'spaces',
        'sync_states',
        'tags',
        'themes',
        'trusted_devices',
      ].sort(),
    );
    sqlite.close();
  });

  it('migrations and seed are idempotent across restarts', () => {
    open().sqlite.close();
    const { db, sqlite } = open();
    expect(
      db
        .select()
        .from(spaces)
        .all()
        .map((s) => s.nameKey),
    ).toEqual(['seed.spaces.private', 'seed.spaces.business']);
    expect(db.select().from(relationshipTypes).all()).toHaveLength(6);
    sqlite.close();
  });

  it('0019 keeps the birthday choice of existing calendar feeds', () => {
    // The migrations up to 0018, as an instance before this change had them.
    const old = migrationsBefore(join(dir, 'migrations-0018'), '0019');
    const before = createDb(dir);
    runMigrations(before.db, old);
    before.sqlite.exec(`
      insert into calendar_feeds (id, name, token_hash, include_birthdays) values
        ('a', 'with', 'h1', 1), ('b', 'without', 'h2', 0);
    `);
    before.sqlite.close();

    const { db, sqlite } = open();
    expect(
      db
        .select({ id: calendarFeeds.id, birthdays: calendarFeeds.birthdays })
        .from(calendarFeeds)
        .orderBy(calendarFeeds.id)
        .all(),
    ).toEqual([
      { id: 'a', birthdays: 'all' },
      { id: 'b', birthdays: 'none' },
    ]);
    sqlite.close();
  });

  it('does not re-seed after the user removed seeded rows', () => {
    const first = open();
    first.db.delete(relationshipTypes).run();
    first.sqlite.close();
    const { db, sqlite } = open();
    expect(db.select().from(relationshipTypes).all()).toHaveLength(0);
    sqlite.close();
  });

  it('validates birthdays (year optional)', () => {
    const { db, sqlite } = open();
    const spaceId = db.select().from(spaces).get()!.id;
    for (const birthday of ['--03-14', '1985-03-14']) {
      expect(() =>
        db.insert(people).values({ spaceId, firstName: 'A', birthday }).run(),
      ).not.toThrow();
    }
    expect(() =>
      db.insert(people).values({ spaceId, firstName: 'B', birthday: '14.03.1985' }).run(),
    ).toThrow(/CHECK/);
    sqlite.close();
  });

  it('folds diacritics in the search index', () => {
    const { db, sqlite } = open();
    db.run(
      sql`insert into search_index (rowid, name, details, notes) values (1, 'Jürgen Müller', '', '')`,
    );
    const hits = db.all(sql`select rowid from search_index where search_index match 'muller'`);
    expect(hits).toHaveLength(1);
    sqlite.close();
  });
});
