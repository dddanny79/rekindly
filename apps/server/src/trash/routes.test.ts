import { existsSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { eq, sql } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Entry, Organization, Person, SearchResponse, TrashItem } from '@app/shared';
import { entries, files, people, relationshipTypes, themes } from '../db/schema';
import { log } from '../lib/log';
import { createSignedInApp } from '../test/helpers';
import { purgeExpired } from './service';

let t: Awaited<ReturnType<typeof createSignedInApp>>;
beforeEach(async () => {
  t = await createSignedInApp();
});
afterEach(() => t.cleanup());

const post = <T>(path: string, json?: unknown, status = 201) =>
  t.json<T>(t.request(`/api/v1${path}`, { method: 'POST', json }), status);
async function del(path: string, status = 204) {
  const res = await t.request(`/api/v1${path}`, { method: 'DELETE' });
  expect(res.status, await res.clone().text()).toBe(status);
  return res;
}
async function restore(kind: string, id: string, status = 204) {
  const res = await t.request(`/api/v1/trash/${kind}/${id}/restore`, { method: 'POST' });
  expect(res.status, await res.clone().text()).toBe(status);
  return res;
}
const trash = () => t.json<{ items: TrashItem[] }>(t.request('/api/v1/trash')).then((r) => r.items);
const person = (firstName: string, lastName = 'Papierkorb', spaceId = t.businessSpace) =>
  post<Person>('/people', { spaceId, firstName, lastName });
const found = async (q: string) =>
  (await t.json<SearchResponse>(t.request(`/api/v1/search?q=${encodeURIComponent(q)}`))).results
    .length > 0;

describe('trash', () => {
  it('a deleted person is not found, after restoring it is again (acceptance)', async () => {
    const p = await person('Rita', 'Rückkehr');
    expect(await found('rückkehr')).toBe(true);
    await del(`/people/${p.id}`);
    expect(await found('rückkehr')).toBe(false);
    expect((await t.request(`/api/v1/people/${p.id}`)).status).toBe(404);

    const [entry] = await trash();
    expect(entry).toMatchObject({
      kind: 'person',
      id: p.id,
      label: { name: 'Rita Rückkehr' },
      spaceId: t.businessSpace,
    });
    expect(Date.parse(entry!.purgeAt) - Date.parse(entry!.deletedAt)).toBe(30 * 86_400_000);

    await restore('person', p.id);
    expect(await found('rückkehr')).toBe(true);
    expect((await t.request(`/api/v1/people/${p.id}`)).status).toBe(200);
    expect(await trash()).toEqual([]);
  });

  it('lists details of a person with their owner and hides them while the owner is trashed', async () => {
    const p = await person('Otto');
    const fact = await post<{ id: string }>(`/people/${p.id}/facts`, { text: 'Spielt Cello' });
    const point = await post<{ id: string }>(`/people/${p.id}/contact-points`, {
      kind: 'email',
      label: 'Arbeit',
      value: 'otto@example.com',
    });
    await del(`/people/${p.id}/facts/${fact.id}`);
    await del(`/people/${p.id}/contact-points/${point.id}`);
    const items = await trash();
    expect(items.map((i) => [i.kind, i.label.name, i.detail])).toEqual(
      expect.arrayContaining([
        ['fact', 'Spielt Cello', null],
        ['contactPoint', 'otto@example.com', 'Arbeit'],
      ]),
    );
    expect(items[0]!.owner).toEqual({ type: 'person', id: p.id, name: 'Otto Papierkorb' });

    // Trashing the person hides its trashed details; they cannot be restored alone.
    await del(`/people/${p.id}`);
    expect((await trash()).map((i) => i.kind)).toEqual(['person']);
    await restore('fact', fact.id, 409);

    await restore('person', p.id);
    await restore('fact', fact.id);
    const back = await t.json<Person>(t.request(`/api/v1/people/${p.id}`));
    expect(back.facts.map((f) => f.text)).toEqual(['Spielt Cello']);
  });

  it('restores entries, follow-ups, organizations and catalog items', async () => {
    const p = await person('Erna');
    const org = await post<Organization>('/organizations', {
      spaceId: t.businessSpace,
      name: 'Werk',
    });
    const call = await post<Entry>('/entries', {
      kind: 'call',
      bodyMd: 'Über den Umzug gesprochen',
      personIds: [p.id],
    });
    const reminder = await post<{ id: string }>(`/people/${p.id}/reminders`, {
      title: 'Zurückrufen',
      dueOn: '2026-10-20',
    });
    const tag = await post<{ id: string }>(`/people/${p.id}/tags`, { name: 'nachbarn' });
    await del(`/entries/${call.id}`);
    await del(`/reminders/${reminder.id}`);
    await del(`/organizations/${org.id}`);
    await del(`/tags/${tag.id}`);

    const items = await trash();
    expect(items.find((i) => i.kind === 'entry')).toMatchObject({
      detail: 'Über den Umzug gesprochen',
      entry: { kind: 'call' },
      owner: { type: 'person', id: p.id },
    });
    expect(items.map((i) => i.kind).sort()).toEqual(['entry', 'organization', 'reminder', 'tag']);

    for (const i of items) await restore(i.kind, i.id);
    expect(await trash()).toEqual([]);
    const back = await t.json<Person>(t.request(`/api/v1/people/${p.id}`));
    expect(back.reminders.map((r) => r.title)).toEqual(['Zurückrufen']);
    expect(back.tags.map((tg) => tg.name)).toEqual(['nachbarn']);
    expect(await found('umzug')).toBe(true);
  });

  it('refuses to restore a tag whose name is taken again', async () => {
    const tag = await post<{ id: string }>('/tags', { name: 'Kunde' });
    await del(`/tags/${tag.id}`);
    await post('/tags', { name: 'kunde' });
    await restore('tag', tag.id, 409);
  });

  it('brings a trashed space back with a person restored into it', async () => {
    const space = await post<{ id: string }>('/spaces', { name: 'Verein' });
    const p = await person('Vera', 'Verein', space.id);
    await del(`/people/${p.id}`);
    await del(`/spaces/${space.id}`);
    await restore('person', p.id);
    const { spaces } = await t.json<{ spaces: { id: string }[] }>(t.request('/api/v1/spaces'));
    expect(spaces.map((s) => s.id)).toContain(space.id);
  });

  it('purges single items, and empties the trash', async () => {
    const keep = await person('Kai');
    const gone = await person('Gina');
    const shared = await post<Entry>('/entries', {
      kind: 'meeting',
      bodyMd: 'Gemeinsames Treffen',
      personIds: [keep.id, gone.id],
    });
    const own = await post<Entry>('/entries', {
      kind: 'note',
      bodyMd: 'Nur Gina',
      personIds: [gone.id],
    });
    await del(`/people/${gone.id}`);
    await del(`/trash/person/${gone.id}`);
    expect(t.db.select().from(people).where(eq(people.id, gone.id)).get()).toBeUndefined();
    // The shared entry stays with Kai; Gina's own note went with her.
    const left = t.db
      .select({ id: entries.id })
      .from(entries)
      .all()
      .map((e) => e.id);
    expect(left).toContain(shared.id);
    expect(left).not.toContain(own.id);
    await del(`/trash/person/${gone.id}`, 404);
    // Live items cannot be purged.
    await del(`/trash/person/${keep.id}`, 404);

    await del(`/people/${keep.id}`);
    const tag = await post<{ id: string }>('/tags', { name: 'weg' });
    await del(`/tags/${tag.id}`);
    const res = await t.json<{ purged: number; kept: number }>(
      t.request('/api/v1/trash', { method: 'DELETE' }),
    );
    expect(res).toEqual({ purged: 2, kept: 0 });
    expect(await trash()).toEqual([]);
    expect(t.db.select().from(entries).all()).toEqual([]);
  });

  it('keeps a relationship type that relationships still use', async () => {
    const a = await person('Anton');
    const b = await person('Berta');
    const type = await post<{ id: string }>('/relationship-types', {
      name: 'Mentor',
      reverseName: 'Mentee',
      symmetric: false,
    });
    await post(`/people/${a.id}/relationships`, { personId: b.id, typeId: type.id });
    await del(`/relationship-types/${type.id}`);
    await del(`/trash/relationshipType/${type.id}`, 409);
    const res = await t.json<{ purged: number; kept: number }>(
      t.request('/api/v1/trash', { method: 'DELETE' }),
    );
    expect(res).toEqual({ purged: 0, kept: 1 });
    expect(
      t.db.select().from(relationshipTypes).where(eq(relationshipTypes.id, type.id)).get(),
    ).toBeDefined();
  });

  it('removes the photo file when a person is purged', async () => {
    const p = await person('Fiona');
    const png = await sharp({
      create: { width: 8, height: 8, channels: 3, background: '#888' },
    })
      .png()
      .toBuffer();
    const body = new FormData();
    body.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'p.png');
    expect((await t.request(`/api/v1/people/${p.id}/photo`, { method: 'PUT', body })).status).toBe(
      200,
    );
    const dir = join(t.dataDir, 'files');
    expect(readdirSync(dir)).toHaveLength(1);
    await del(`/people/${p.id}`);
    expect(readdirSync(dir)).toHaveLength(1);
    await del(`/trash/person/${p.id}`);
    expect(readdirSync(dir)).toHaveLength(0);
    expect(existsSync(dir)).toBe(true);
  });

  it('purges automatically after 30 days', async () => {
    const old = await person('Olga');
    const recent = await person('Rudi');
    await del(`/people/${old.id}`);
    await del(`/people/${recent.id}`);
    t.db
      .update(people)
      .set({ deletedAt: new Date(Date.now() - 31 * 86_400_000).toISOString() })
      .where(eq(people.id, old.id))
      .run();
    expect(await purgeExpired(t.db, t.dataDir)).toEqual({ purged: 1, kept: 0 });
    expect((await trash()).map((i) => i.id)).toEqual([recent.id]);
  });

  it('validates the kind', async () => {
    expect((await t.request('/api/v1/trash/gossip/x/restore', { method: 'POST' })).status).toBe(
      400,
    );
  });
});

describe('emptying the trash after an import into a trashed space', () => {
  it('purges the space and its people, and removes their files', async () => {
    const space = await post<{ id: string }>('/spaces', { name: 'Verein' });
    const p = await person('Ida', 'Beispiel', space.id);
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#468' } })
      .png()
      .toBuffer();
    const body = new FormData();
    body.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'p.png');
    await t.json(t.request(`/api/v1/people/${p.id}/photo`, { method: 'PUT', body }));

    // An import into the space (undone again) leaves its history behind.
    const form = new FormData();
    form.set(
      'file',
      new File(['BEGIN:VCARD\r\nVERSION:3.0\r\nN:Muster;Max;;;\r\nEND:VCARD'], 'max.vcf'),
    );
    form.set('options', JSON.stringify({ spaceId: space.id }));
    const imported = await t.json<{ id: string }>(
      t.request('/api/v1/contact-imports', { method: 'POST', body: form }),
      201,
    );
    await t.json(t.request(`/api/v1/contact-imports/${imported.id}/undo`, { method: 'POST' }));

    await del(`/people/${p.id}`);
    await del(`/spaces/${space.id}`);
    const res = await t.json<{ purged: number; kept: number }>(
      t.request('/api/v1/trash', { method: 'DELETE' }),
    );
    expect(res.kept).toBe(0);
    expect(await trash()).toEqual([]);
    expect(t.db.select().from(files).all()).toEqual([]);
    expect(readdirSync(join(t.dataDir, 'files'))).toHaveLength(0);
  });

  it('still removes the files of people purged before an item that cannot go', async () => {
    const p = await person('Fiona');
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#864' } })
      .png()
      .toBuffer();
    const body = new FormData();
    body.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'p.png');
    await t.json(t.request(`/api/v1/people/${p.id}/photo`, { method: 'PUT', body }));
    await del(`/people/${p.id}`);
    // Something unexpected fails after the person was purged (not a refusal).
    t.db.run(
      sql`create trigger fail_tag_purge before delete on tags begin select raise(abort, 'boom'); end`,
    );
    const tag = await post<{ id: string }>('/tags', { name: 'weg' });
    await del(`/tags/${tag.id}`);
    await t.request('/api/v1/trash', { method: 'DELETE' });
    expect(readdirSync(join(t.dataDir, 'files'))).toHaveLength(0);
  });
});

describe('daily clean-up of leftovers (0.3.7)', () => {
  const dir = () => join(t.dataDir, 'files');
  const stored = (
    name: string,
    createdAt: string,
    extra: Partial<typeof files.$inferInsert> = {},
  ) => {
    writeFileSync(join(dir(), name), 'x');
    return t.db
      .insert(files)
      .values({ path: name, mime: 'image/jpeg', size: 1, sha256: name, createdAt, ...extra })
      .returning()
      .get();
  };

  it('removes photo files nobody uses, but not new, trashed or used ones', async () => {
    const old = '2020-01-01T00:00:00.000Z';
    const orphan = stored('orphan.jpg', old);
    const fresh = stored('fresh.jpg', new Date().toISOString());
    const trashed = stored('trashed.jpg', old, {
      deletedAt: new Date().toISOString(),
      personId: 'someone',
    });
    const used = stored('used.jpg', old);
    const p = await person('Fiona');
    t.db.update(people).set({ photoFileId: used.id }).where(eq(people.id, p.id)).run();

    await purgeExpired(t.db, t.dataDir);
    const left = t.db
      .select({ id: files.id })
      .from(files)
      .all()
      .map((f) => f.id);
    expect(left.sort()).toEqual([fresh.id, trashed.id, used.id].sort());
    expect(existsSync(join(dir(), 'orphan.jpg'))).toBe(false);
    expect(readdirSync(dir()).sort()).toEqual(['fresh.jpg', 'trashed.jpg', 'used.jpg']);
    expect(orphan.id).toBeTruthy();
  });

  it('still cleans up when purging an item fails', async () => {
    stored('orphan.jpg', '2020-01-01T00:00:00.000Z');
    t.db.run(
      sql`create trigger fail_tag_purge before delete on tags begin select raise(abort, 'boom'); end`,
    );
    const tag = await post<{ id: string }>('/tags', { name: 'weg' });
    await del(`/tags/${tag.id}`);
    await expect(
      purgeExpired(t.db, t.dataDir, new Date(Date.now() + 40 * 86_400_000)),
    ).rejects.toThrow('boom');
    expect(existsSync(join(dir(), 'orphan.jpg'))).toBe(false);
  });

  it('a failing clean-up does not hide the error of the purge that failed first', async () => {
    stored('orphan.jpg', '2020-01-01T00:00:00.000Z');
    t.db.run(
      sql`create trigger fail_tag_purge before delete on tags begin select raise(abort, 'purge boom'); end`,
    );
    t.db.run(
      sql`create trigger fail_file_purge before delete on files begin select raise(abort, 'sweep boom'); end`,
    );
    const tag = await post<{ id: string }>('/tags', { name: 'weg' });
    await del(`/tags/${tag.id}`);
    const logged = vi.spyOn(log, 'error').mockImplementation(() => undefined);
    await expect(
      purgeExpired(t.db, t.dataDir, new Date(Date.now() + 40 * 86_400_000)),
    ).rejects.toThrow('purge boom');
    // The clean-up error that was swallowed in favour of it is still in the log.
    expect(
      logged.mock.calls.some((c) =>
        String((c[1] as Error | undefined)?.message).includes('sweep boom'),
      ),
    ).toBe(true);
    logged.mockRestore();
    // Without a failed purge, a failing clean-up is reported — after the rest was done.
    t.db
      .insert(themes)
      .values({ data: { name: 'weg' }, deletedAt: '2020-01-01T00:00:00.000Z' })
      .run();
    t.db.run(sql`drop trigger fail_tag_purge`);
    t.db.run(sql`delete from tags`);
    await expect(
      purgeExpired(t.db, t.dataDir, new Date(Date.now() + 40 * 86_400_000)),
    ).rejects.toThrow('sweep boom');
    expect(t.db.select().from(themes).all()).toEqual([]);
  });
});

describe('photos in the trash (0.3.6)', () => {
  async function upload(personId: string, color: string) {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: color } })
      .png()
      .toBuffer();
    const body = new FormData();
    body.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'p.png');
    return t.json<Person>(t.request(`/api/v1/people/${personId}/photo`, { method: 'PUT', body }));
  }
  const fileId = (p: Person) => p.photoUrl!.split('/').pop()!;
  const onDisk = () => readdirSync(join(t.dataDir, 'files')).length;
  const current = (id: string) => t.json<Person>(t.request(`/api/v1/people/${id}`));

  it('a replaced photo waits in the trash and can be put back', async () => {
    const p = await person('Fiona');
    const first = fileId(await upload(p.id, '#888'));
    const second = fileId(await upload(p.id, '#123'));
    expect(onDisk()).toBe(2);

    const [item] = await trash();
    expect(item).toMatchObject({
      kind: 'photo',
      id: first,
      label: { name: null, nameKey: 'trash.photo' },
      owner: { type: 'person', id: p.id, name: 'Fiona Papierkorb' },
      spaceId: t.businessSpace,
      photoUrl: `/api/v1/files/${first}`,
    });
    expect((await t.request(item!.photoUrl!)).status).toBe(200);

    // Putting it back swaps: the photo the person has now goes to the trash.
    await restore('photo', first);
    expect(fileId(await current(p.id))).toBe(first);
    expect((await trash()).map((i) => [i.kind, i.id])).toEqual([['photo', second]]);
  });

  it('a removed photo comes back; purging it removes the file', async () => {
    const p = await person('Paula');
    const id = fileId(await upload(p.id, '#888'));
    await del(`/people/${p.id}/photo`, 200);
    expect((await current(p.id)).photoUrl).toBeNull();
    await restore('photo', id);
    expect(fileId(await current(p.id))).toBe(id);

    await del(`/people/${p.id}/photo`, 200);
    await del(`/trash/photo/${id}`);
    expect(onDisk()).toBe(0);
    expect(await trash()).toEqual([]);
  });

  it('earlier photos are hidden with a trashed person and purged along with them', async () => {
    const p = await person('Helga');
    await upload(p.id, '#888');
    await upload(p.id, '#123');
    await del(`/people/${p.id}`);
    expect((await trash()).map((i) => i.kind)).toEqual(['person']);
    await restore(
      'photo',
      (await t.db.select().from(files).all()).find((f) => f.deletedAt)!.id,
      409,
    );

    await del(`/trash/person/${p.id}`);
    expect(onDisk()).toBe(0);
    expect(t.db.select().from(files).all()).toEqual([]);
  });

  it('merging keeps the photo the kept person takes over; their old one goes to the trash', async () => {
    const keep = await person('Jana', 'Berger');
    const other = await person('Jana', 'Berger-Doppelt');
    const old = fileId(await upload(keep.id, '#888'));
    const taken = fileId(await upload(other.id, '#123'));

    await post('/duplicates/merge', { keepId: keep.id, mergeId: other.id, take: ['photo'] }, 200);
    expect(fileId(await current(keep.id))).toBe(taken);
    const items = await trash();
    expect(items.find((i) => i.kind === 'photo')).toMatchObject({
      id: old,
      owner: { id: keep.id },
    });

    // Emptying the trash removes the merged person and the replaced photo, never the kept one.
    await del('/trash', 200);
    expect(onDisk()).toBe(1);
    expect((await t.request(`/api/v1/files/${taken}`)).status).toBe(200);
  });

  it('purging a person never removes a photo someone else still uses', async () => {
    // Merges before 0.3.6 left the merged person pointing to the kept person's photo.
    const keep = await person('Karl');
    const other = await person('Karl', 'Kopie');
    const shared = fileId(await upload(keep.id, '#888'));
    t.db.update(people).set({ photoFileId: shared }).where(eq(people.id, other.id)).run();
    await del(`/people/${other.id}`);
    await del(`/trash/person/${other.id}`);
    expect(onDisk()).toBe(1);
    expect((await t.request(`/api/v1/files/${shared}`)).status).toBe(200);
  });

  it('removed photos are purged after 30 days like everything else', async () => {
    const p = await person('Olga');
    const id = fileId(await upload(p.id, '#888'));
    await del(`/people/${p.id}/photo`, 200);
    t.db
      .update(files)
      .set({ deletedAt: new Date(Date.now() - 31 * 86_400_000).toISOString() })
      .where(eq(files.id, id))
      .run();
    expect(await purgeExpired(t.db, t.dataDir)).toEqual({ purged: 1, kept: 0 });
    expect(onDisk()).toBe(0);
  });
});
