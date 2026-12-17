import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CreateAppPasswordResponse, Entry, Person, TrashItem } from '@app/shared';
import { createSignedInApp, OWNER } from '../test/helpers';
import { unfold } from './vcard';
import { adoptKeptDates } from './inbound';
import { davCards, davExtras, people, settings } from '../db/schema';
import { purgeExpired } from '../trash/service';
import { instanceSetting } from '../backup/service';
import { log } from '../lib/log';
import { DAV_INSTANCE_SETTING } from './sync-token';

let t: Awaited<ReturnType<typeof createSignedInApp>>;
beforeEach(async () => {
  t = await createSignedInApp();
});
afterEach(() => t.cleanup());

const post = <T>(path: string, json: unknown, status = 201) =>
  t.json<T>(t.request(`/api/v1${path}`, { method: 'POST', json }), status);
const patch = <T>(path: string, json: unknown) =>
  t.json<T>(t.request(`/api/v1${path}`, { method: 'PATCH', json }));

async function person(
  firstName: string,
  lastName: string,
  extra: Record<string, unknown> = {},
  spaceId = t.businessSpace,
) {
  const created = await post<Person>('/people', { spaceId, firstName, lastName });
  return Object.keys(extra).length ? patch<Person>(`/people/${created.id}`, extra) : created;
}

async function appPassword(spaceIds: string[] | null = null) {
  return post<CreateAppPasswordResponse>('/app-passwords', { name: 'iPhone', spaceIds });
}

/** A CardDAV client: Basic auth, no cookies. */
function client(username: string, password: string) {
  const auth = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
  return (method: string, path: string, body?: string, headers: Record<string, string> = {}) =>
    t.app.request(path, { method, body, headers: { authorization: auth, ...headers } });
}

const PROPFIND = (props: string) =>
  `<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav" xmlns:cs="http://calendarserver.org/ns/"><d:prop>${props}</d:prop></d:propfind>`;

const hrefs = (xml: string) => [...xml.matchAll(/<d:href>([^<]+)<\/d:href>/g)].map((m) => m[1]!);

async function davClient(spaceIds: string[] | null = null) {
  const created = await appPassword(spaceIds);
  return client(created.username, created.password);
}

describe('app passwords', () => {
  it('are created once, listed without the password and revoked', async () => {
    const created = await appPassword([t.privateSpace]);
    expect(created.password).toMatch(/^[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}-[a-z2-9]{4}$/);
    expect(created.username).toBe(OWNER.email);
    expect(created.server).toBe('localhost:3000');
    expect(created.url).toBe('http://localhost:3000/dav/');
    const { appPasswords } = await t.json<{ appPasswords: object[] }>(
      t.request('/api/v1/app-passwords'),
    );
    expect(appPasswords).toEqual([
      expect.objectContaining({ name: 'iPhone', spaceIds: [t.privateSpace] }),
    ]);
    expect(JSON.stringify(appPasswords)).not.toContain(created.password);

    const dav = client(created.username, created.password);
    expect((await dav('PROPFIND', '/dav/', PROPFIND('<d:current-user-principal/>'))).status).toBe(
      207,
    );
    await t.request(`/api/v1/app-passwords/${created.appPassword.id}`, { method: 'DELETE' });
    expect((await dav('PROPFIND', '/dav/')).status).toBe(401);
    expect(await post('/app-passwords', { name: 'x', spaceIds: ['nope'] }, 400)).toBeTruthy();
  });
});

describe('CardDAV', () => {
  it('asks for credentials and rejects the login password', async () => {
    const created = await appPassword();
    const anonymous = await t.app.request('/dav/', { method: 'PROPFIND' });
    expect(anonymous.status).toBe(401);
    expect(anonymous.headers.get('www-authenticate')).toContain('Basic');
    expect((await client(OWNER.email, OWNER.password)('PROPFIND', '/dav/')).status).toBe(401);
    expect((await client('someone@else', created.password)('PROPFIND', '/dav/')).status).toBe(401);
    // The email is case-insensitive.
    expect(
      (await client(OWNER.email.toUpperCase(), created.password)('PROPFIND', '/dav/')).status,
    ).toBe(207);
  });

  it('is discovered like iOS does it', async () => {
    const dav = await davClient();
    const wellKnown = await t.app.request('/.well-known/carddav', { method: 'PROPFIND' });
    expect(wellKnown.status).toBe(301);
    expect(wellKnown.headers.get('location')).toBe('/dav/');

    const root = await (
      await dav('PROPFIND', '/dav/', PROPFIND('<d:current-user-principal/>'))
    ).text();
    expect(root).toContain('<d:current-user-principal><d:href>/dav/principal/</d:href>');
    const principal = await (
      await dav(
        'PROPFIND',
        '/dav/principal/',
        PROPFIND('<card:addressbook-home-set/><d:displayname/>'),
      )
    ).text();
    expect(principal).toContain('<card:addressbook-home-set><d:href>/dav/addressbooks/</d:href>');
    expect(principal).toContain(`<d:displayname>${OWNER.name}</d:displayname>`);

    const home = await (
      await dav(
        'PROPFIND',
        '/dav/addressbooks/',
        PROPFIND(
          '<d:resourcetype/><d:displayname/><cs:getctag/><d:current-user-privilege-set/><x:foo xmlns:x="urn:x"/>',
        ),
        { depth: '1' },
      )
    ).text();
    expect(home).toContain('<d:href>/dav/addressbooks/contacts/</d:href>');
    expect(home).toContain('<card:addressbook/>');
    expect(home).toContain('<d:privilege><d:write/></d:privilege>');
    // Unknown properties are reported as 404 in their own namespace.
    expect(home).toMatch(/<x\d:foo xmlns:x\d="urn:x"\/>.*404 Not Found/);
  });

  it('lists only synced contacts of the password’s spaces', async () => {
    const jana = await person('Jana', 'Berger');
    const archived = await person('Arne', 'Archiv', { archived: true });
    const trashed = await person('Tina', 'Trash');
    await t.request(`/api/v1/people/${trashed.id}`, { method: 'DELETE' });
    await post(`/people/${jana.id}/relationships`, {
      newPerson: { firstName: 'Lea', lastName: 'Berger' },
      typeId: t.typeId('parent'),
      reverse: true,
    });
    const privat = await person('Paul', 'Privat', {}, t.privateSpace);

    const list = async (spaceIds: string[] | null) => {
      const dav = await davClient(spaceIds);
      const xml = await (
        await dav('PROPFIND', '/dav/addressbooks/contacts/', PROPFIND('<d:getetag/>'), {
          depth: '1',
        })
      ).text();
      return hrefs(xml).filter((h) => h.endsWith('.vcf'));
    };
    expect((await list(null)).sort()).toEqual(
      [
        `/dav/addressbooks/contacts/${jana.id}.vcf`,
        `/dav/addressbooks/contacts/${privat.id}.vcf`,
      ].sort(),
    );
    expect(await list([t.privateSpace])).toEqual([`/dav/addressbooks/contacts/${privat.id}.vcf`]);
    expect(archived.archivedAt).not.toBeNull();
  });

  it('serves vCards with deep link, yearless birthday and organization', async () => {
    const company = await post<{ id: string }>('/organizations', {
      spaceId: t.businessSpace,
      name: 'Beispiel GmbH',
    });
    const site = await post<{ id: string }>('/organizations', {
      spaceId: t.businessSpace,
      name: 'Standort Köln',
      parentId: company.id,
    });
    const jana = await post<Person>('/people', {
      spaceId: t.businessSpace,
      firstName: 'Jana',
      lastName: 'Müller',
      organizationId: site.id,
      role: 'Einkauf',
    });
    await patch(`/people/${jana.id}`, { birthday: '--10-24', summary: 'Kundin' });
    await post(`/people/${jana.id}/contact-points`, {
      kind: 'phone',
      label: 'Mobil',
      value: '+49 170 5550142',
    });

    const dav = await davClient();
    const res = await dav('GET', `/dav/addressbooks/contacts/${jana.id}.vcf`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/vcard');
    const lines = unfold(await res.text());
    expect(lines).toEqual(
      expect.arrayContaining([
        'N:Müller;Jana;;;',
        'BDAY;X-APPLE-OMIT-YEAR=1604:1604-10-24',
        'ORG:Beispiel GmbH;Standort Köln',
        'TITLE:Einkauf',
        'NOTE:Kundin',
        'TEL;type=CELL:+49 170 5550142',
        `applink.URL:http://localhost:3000/people/${jana.id}`,
      ]),
    );
    expect(res.headers.get('etag')).toMatch(/^"[0-9a-f]{20}"$/);

    const multi = await (
      await dav(
        'REPORT',
        '/dav/addressbooks/contacts/',
        `<card:addressbook-multiget xmlns:d="DAV:" xmlns:card="urn:ietf:params:xml:ns:carddav"><d:prop><d:getetag/><card:address-data/></d:prop><d:href>/dav/addressbooks/contacts/${jana.id}.vcf</d:href><d:href>/dav/addressbooks/contacts/missing.vcf</d:href></card:addressbook-multiget>`,
      )
    ).text();
    expect(multi).toContain('N:Müller;Jana;;;');
    expect(multi).toMatch(/missing\.vcf<\/d:href><d:status>HTTP\/1.1 404/);
  });

  it('reports changes and removals with sync-collection', async () => {
    const jana = await person('Jana', 'Berger');
    const tom = await person('Tom', 'Weber');
    const dav = await davClient();
    const sync = async (token: string) =>
      (
        await dav(
          'REPORT',
          '/dav/addressbooks/contacts/',
          `<d:sync-collection xmlns:d="DAV:"><d:sync-token>${token}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`,
        )
      ).text();
    const first = await sync('');
    expect(hrefs(first).length).toBe(2);
    const token = /<d:sync-token>([^<]+)<\/d:sync-token>/.exec(first)![1]!;
    expect(token).toMatch(/^http:\/\/localhost:3000\/dav\/sync\/[0-9a-f]+-\d+$/);

    expect(hrefs(await sync(token))).toEqual([]);
    await patch(`/people/${jana.id}`, { lastName: 'Berger-Klein' });
    await t.request(`/api/v1/people/${tom.id}`, { method: 'DELETE' });
    const changes = await sync(token);
    expect(changes).toContain(
      `<d:href>/dav/addressbooks/contacts/${jana.id}.vcf</d:href><d:propstat>`,
    );
    expect(changes).toContain(
      `<d:href>/dav/addressbooks/contacts/${tom.id}.vcf</d:href><d:status>HTTP/1.1 404 Not Found</d:status>`,
    );

    const invalid = await dav(
      'REPORT',
      '/dav/addressbooks/contacts/',
      '<d:sync-collection xmlns:d="DAV:"><d:sync-token>http://x/dav/sync/999999</d:sync-token></d:sync-collection>',
    );
    expect(invalid.status).toBe(403);
    expect(await invalid.text()).toContain('valid-sync-token');
  });

  it('takes changes from the phone, trashes removed details and logs them (acceptance)', async () => {
    const jana = await person('Jana', 'Berger');
    await post(`/people/${jana.id}/contact-points`, {
      kind: 'phone',
      label: 'Mobil',
      value: '+49 170 1',
    });
    const dav = await davClient();
    const url = `/dav/addressbooks/contacts/${jana.id}.vcf`;
    const get = await dav('GET', url);
    const etag = get.headers.get('etag')!;
    const edited = (await get.text())
      .replace('TEL;type=CELL:+49 170 1', 'TEL;type=CELL:+49 170 2')
      .replace(
        'N:Berger;Jana;;;',
        'N:Berger;Jana;;;\r\nitem7.X-ABDATE:2019-05-01\r\nitem7.X-ABLabel:_$!<Anniversary>!$_',
      );

    expect((await dav('PUT', url, edited, { 'if-match': '"stale"' })).status).toBe(412);
    expect((await dav('PUT', url, edited, { 'if-match': etag })).status).toBe(204);

    const after = await t.json<Person>(t.request(`/api/v1/people/${jana.id}`));
    expect(after.contactPoints.map((p) => p.value)).toEqual(['+49 170 2']);
    const trash = await t.json<{ items: TrashItem[] }>(t.request('/api/v1/trash'));
    expect(trash.items).toEqual([
      expect.objectContaining({
        kind: 'contactPoint',
        label: { name: '+49 170 1', nameKey: null },
      }),
    ]);
    const { entries } = await t.json<{ entries: Entry[] }>(
      t.request(`/api/v1/entries?personId=${jana.id}`),
    );
    expect(entries[0]).toMatchObject({ kind: 'note', title: 'Über Sync geändert', source: 'sync' });
    // The change log is not searchable (it would match every changed number).
    const found = await t.json<{ results: unknown[] }>(t.request('/api/v1/search?q=papierkorb'));
    expect(found.results).toEqual([]);
    expect(entries[0]!.bodyMd).toContain('Telefon hinzugefügt: +49 170 2');
    expect(entries[0]!.bodyMd).toContain('Telefon in den Papierkorb: +49 170 1');
    // The iPhone's anniversary is the wedding anniversary.
    expect(after.dates).toEqual([
      expect.objectContaining({ kind: 'wedding', label: null, date: '2019-05-01' }),
    ]);
    expect(entries[0]!.bodyMd).toContain('Hochzeitstag hinzugefügt: 2019-05-01');

    // iOS sends a yearless birthday back without X-APPLE-OMIT-YEAR: still yearless.
    const current = await dav('GET', url);
    const yearless = (await current.text()).replace(
      'N:Berger;Jana;;;',
      'N:Berger;Jana;;;\r\nBDAY;VALUE=date:1604-10-24',
    );
    expect(
      (await dav('PUT', url, yearless, { 'if-match': current.headers.get('etag')! })).status,
    ).toBe(204);
    expect((await t.json<Person>(t.request(`/api/v1/people/${jana.id}`))).birthday).toBe('--10-24');

    // And goes back to the phone as Apple's anniversary.
    const back = unfold(await (await dav('GET', url)).text());
    const group = back.find((l) => l.endsWith('.X-ABDATE:2019-05-01'))!.split('.')[0];
    expect(back).toContain(`${group}.X-ABLabel:_$!<Anniversary>!$_`);
  });

  it('recurring days go both ways: own labels, without year, removed on the phone', async () => {
    const jana = await person('Jana', 'Berger');
    await post(`/people/${jana.id}/dates`, { kind: 'memorial', date: '--03-10' });
    await post(`/people/${jana.id}/dates`, {
      kind: 'custom',
      label: 'Hauskauf',
      date: '2019-09-01',
    });
    const dav = await davClient();
    const url = `/dav/addressbooks/contacts/${jana.id}.vcf`;
    const get = await dav('GET', url);
    const text = await get.text();
    const lines = unfold(text);
    expect(lines).toContain('item1.X-ABDATE;X-APPLE-OMIT-YEAR=1604:1604-03-10');
    expect(lines).toContain('item1.X-ABLabel:Todestag');
    expect(lines).toContain('item2.X-ABDATE:2019-09-01');
    expect(lines).toContain('item2.X-ABLabel:Hauskauf');

    // On the phone: the custom day removed, a name day added.
    const edited = text
      .replace('item2.X-ABDATE:2019-09-01\r\nitem2.X-ABLabel:Hauskauf\r\n', '')
      .replace(
        'N:Berger;Jana;;;',
        'N:Berger;Jana;;;\r\nitem9.X-ABDATE;X-APPLE-OMIT-YEAR=1604:1604-07-26\r\nitem9.X-ABLabel:Namenstag',
      );
    const put = await dav('PUT', url, edited, { 'if-match': get.headers.get('etag')! });
    expect(put.status).toBe(204);
    const after = await t.json<Person>(t.request(`/api/v1/people/${jana.id}`));
    expect(after.dates.map((d) => [d.kind, d.label, d.date])).toEqual([
      ['memorial', null, '--03-10'],
      ['nameday', null, '--07-26'],
    ]);
    const trash = await t.json<{ items: TrashItem[] }>(t.request('/api/v1/trash'));
    expect(trash.items).toEqual([
      expect.objectContaining({ kind: 'personDate', label: { name: 'Hauskauf', nameKey: null } }),
    ]);
  });

  it('a day whose date changed on the phone keeps its reminder switch', async () => {
    const jana = await person('Jana', 'Berger');
    await post(`/people/${jana.id}/dates`, { kind: 'memorial', date: '2020-03-10', remind: false });
    await post(`/people/${jana.id}/dates`, { kind: 'wedding', date: '2016-03-12' });
    const dav = await davClient();
    const url = `/dav/addressbooks/contacts/${jana.id}.vcf`;
    const get = await dav('GET', url);
    const text = await get.text();
    expect(text).toContain('X-ABDATE:2020-03-10');
    const edited = text.replace('X-ABDATE:2020-03-10', 'X-ABDATE:2020-03-11');
    const put = await dav('PUT', url, edited, { 'if-match': get.headers.get('etag')! });
    expect(put.status).toBe(204);
    const after = await t.json<Person>(t.request(`/api/v1/people/${jana.id}`));
    expect(after.dates.map((d) => [d.kind, d.date, d.remind])).toEqual([
      ['memorial', '2020-03-11', false],
      ['wedding', '2016-03-12', true],
    ]);
  });

  it('turns dates that older versions kept as unknown lines into recurring days', async () => {
    const jana = await person('Jana', 'Berger');
    t.db
      .insert(davExtras)
      .values({
        personId: jana.id,
        lines: [
          'extra1.X-ABDATE:2019-05-01',
          'extra1.X-ABLabel:_$!<Anniversary>!$_',
          'X-ABRELATEDNAMES:Anna',
        ].join('\n'),
      })
      .run();
    expect(adoptKeptDates(t.db, 'de')).toBe(1);
    expect(adoptKeptDates(t.db, 'de')).toBe(0);
    const after = await t.json<Person>(t.request(`/api/v1/people/${jana.id}`));
    expect(after.dates.map((d) => [d.kind, d.date])).toEqual([['wedding', '2019-05-01']]);
    const dav = await davClient();
    const lines = unfold(
      await (await dav('GET', `/dav/addressbooks/contacts/${jana.id}.vcf`)).text(),
    );
    expect(lines.filter((l) => l.includes('X-ABDATE'))).toEqual(['item1.X-ABDATE:2019-05-01']);
    expect(lines).toContain('X-ABRELATEDNAMES:Anna');
  });

  it('answers a PUT with the new ETag, so the next change from the phone fits', async () => {
    const jana = await person('Jana', 'Berger');
    await post(`/people/${jana.id}/contact-points`, { kind: 'email', value: 'jana@example.com' });
    const dav = await davClient();
    const url = `/dav/addressbooks/contacts/${jana.id}.vcf`;
    const first = await dav('GET', url);
    // Like iOS: change the email, PUT, then change it again with the returned ETag.
    const card1 = (await first.text()).replace('jana@example.com', 'jana@example.org');
    const put1 = await dav('PUT', url, card1, { 'if-match': first.headers.get('etag')! });
    expect(put1.status).toBe(204);
    const etag1 = put1.headers.get('etag');
    expect(etag1).toBe((await dav('GET', url)).headers.get('etag'));
    const card2 = card1.replace('jana@example.org', 'jana@example.net');
    expect((await dav('PUT', url, card2, { 'if-match': etag1! })).status).toBe(204);
    const after = await t.json<Person>(t.request(`/api/v1/people/${jana.id}`));
    expect(after.contactPoints.map((p) => p.value)).toEqual(['jana@example.net']);

    // When the server keeps something the phone removed, no ETag: the phone refetches.
    const company = await post<{ id: string }>('/organizations', {
      spaceId: t.businessSpace,
      name: 'Bleibt GmbH',
    });
    await post(`/people/${jana.id}/affiliations`, { organizationId: company.id, isPrimary: true });
    const withOrg = await dav('GET', url);
    const withoutOrg = (await withOrg.text()).replace(/ORG:[^\r]*\r\n/, '');
    const put3 = await dav('PUT', url, withoutOrg, { 'if-match': withOrg.headers.get('etag')! });
    expect(put3.status).toBe(204);
    expect(put3.headers.get('etag')).toBeNull();
  });

  it('takes a new photo from the phone once, not again on every save', async () => {
    const jana = await person('Jana', 'Berger');
    const dav = await davClient();
    const url = `/dav/addressbooks/contacts/${jana.id}.vcf`;
    const jpeg = (
      await sharp({
        create: { width: 40, height: 40, channels: 3, background: '#a33' },
      })
        .jpeg()
        .toBuffer()
    ).toString('base64');
    const get = await dav('GET', url);
    const withPhoto = (await get.text()).replace(
      'END:VCARD',
      `PHOTO;ENCODING=b;TYPE=JPEG:${jpeg}\r\nEND:VCARD`,
    );
    const put1 = await dav('PUT', url, withPhoto, { 'if-match': get.headers.get('etag')! });
    expect(put1.status).toBe(204);
    const photo1 = (await t.json<Person>(t.request(`/api/v1/people/${jana.id}`))).photoUrl;
    expect(photo1).toMatch(/^\/api\/v1\/files\//);

    // Same photo again with another change: no new file, no "photo changed".
    const put2 = await dav(
      'PUT',
      url,
      withPhoto.replace('N:Berger;Jana;;;', 'N:Berger;Jana;Maria;;'),
      {
        'if-match': put1.headers.get('etag') ?? (await dav('GET', url)).headers.get('etag')!,
      },
    );
    expect(put2.status).toBe(204);
    const after = await t.json<Person>(t.request(`/api/v1/people/${jana.id}`));
    expect(after.photoUrl).toBe(photo1);
    expect(after.middleName).toBe('Maria');
    const { entries } = await t.json<{ entries: Entry[] }>(
      t.request(`/api/v1/entries?personId=${jana.id}`),
    );
    expect(entries.filter((e) => e.bodyMd.includes('Foto geändert'))).toHaveLength(1);

    // Another photo from the phone: the one before waits in the trash (0.3.6).
    const blue = (
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#33a' } })
        .jpeg()
        .toBuffer()
    ).toString('base64');
    const current = await dav('GET', url);
    const put3 = await dav('PUT', url, withPhoto.replace(jpeg, blue), {
      'if-match': current.headers.get('etag')!,
    });
    expect(put3.status).toBe(204);
    const replaced = await t.json<Person>(t.request(`/api/v1/people/${jana.id}`));
    expect(replaced.photoUrl).not.toBe(photo1);
    const { items } = await t.json<{ items: TrashItem[] }>(t.request('/api/v1/trash'));
    expect(items).toMatchObject([{ kind: 'photo', photoUrl: photo1, owner: { id: jana.id } }]);
  });

  it('creates contacts from the phone under their own name and UID', async () => {
    const dav = await davClient([t.privateSpace]);
    const name = 'B6A1C4E2-1D2F-4E5A-9C3B-7F8E9D0A1B2C';
    const card = [
      'BEGIN:VCARD',
      'VERSION:3.0',
      `UID:${name}`,
      'N:Neu;Nora;;;',
      'FN:Nora Neu',
      'ORG:Muster AG;Vertrieb',
      'TITLE:Leitung',
      'BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-08',
      'END:VCARD',
      '',
    ].join('\r\n');
    const res = await dav('PUT', `/dav/addressbooks/contacts/${name}.vcf`, card, {
      'if-none-match': '*',
    });
    expect(res.status).toBe(201);
    const back = unfold(await (await dav('GET', `/dav/addressbooks/contacts/${name}.vcf`)).text());
    expect(back).toContain(`UID:${name}`);
    expect(back).toContain('BDAY;X-APPLE-OMIT-YEAR=1604:1604-03-08');
    expect(back).toContain('ORG:Muster AG;Vertrieb');

    const { people } = await t.json<{
      people: {
        id: string;
        displayName: string;
        spaceId: string;
        role: string;
        organization: { name: string };
      }[];
    }>(t.request('/api/v1/people'));
    expect(people).toEqual([
      expect.objectContaining({
        displayName: 'Nora Neu',
        spaceId: t.privateSpace,
        role: 'Leitung',
        organization: expect.objectContaining({ name: 'Vertrieb' }),
      }),
    ]);
    const { entries } = await t.json<{ entries: Entry[] }>(
      t.request(`/api/v1/entries?personId=${people[0]!.id}`),
    );
    expect(entries[0]!.title).toBe('Über Sync angelegt');
    // Again with If-None-Match: it exists now.
    expect(
      (await dav('PUT', `/dav/addressbooks/contacts/${name}.vcf`, card, { 'if-none-match': '*' }))
        .status,
    ).toBe(412);
  });

  it('moves a contact deleted on the phone to the trash (acceptance)', async () => {
    const jana = await person('Jana', 'Berger');
    const dav = await davClient();
    const url = `/dav/addressbooks/contacts/${jana.id}.vcf`;
    expect((await dav('DELETE', url)).status).toBe(204);
    expect((await t.request(`/api/v1/people/${jana.id}`)).status).toBe(404);
    const trash = await t.json<{ items: TrashItem[] }>(t.request('/api/v1/trash'));
    expect(trash.items).toEqual([expect.objectContaining({ kind: 'person', id: jana.id })]);
    expect((await dav('GET', url)).status).toBe(404);
    // Restored in the app → back in the address book.
    await t.request(`/api/v1/trash/person/${jana.id}/restore`, { method: 'POST' });
    expect((await dav('GET', url)).status).toBe(200);
  });

  it('keeps the old values of name, nickname, birthday, summary and role in the log', async () => {
    const jana = await person('Jana', 'Berger', {
      nickname: 'Jani',
      birthday: '1980-03-12',
      summary: 'Einkauf bei Northwind',
    });
    const company = await post<{ id: string }>('/organizations', {
      spaceId: t.businessSpace,
      name: 'Northwind',
    });
    await post(`/people/${jana.id}/affiliations`, {
      organizationId: company.id,
      role: 'Einkauf',
      isPrimary: true,
    });
    const dav = await davClient();
    const url = `/dav/addressbooks/contacts/${jana.id}.vcf`;
    const get = await dav('GET', url);
    const edited = unfold(await get.text())
      .filter((l) => !/^(NICKNAME|BDAY)/.test(l))
      .map((l) =>
        l
          .replace(/^N:Berger;/, 'N:Bergmann;')
          .replace(/^FN:.*/, 'FN:Jana Bergmann')
          .replace(/^NOTE:.*/, 'NOTE:Leitet den Einkauf')
          .replace(/^TITLE:.*/, 'TITLE:Leitung Einkauf'),
      )
      .join('\r\n');
    expect((await dav('PUT', url, edited, { 'if-match': get.headers.get('etag')! })).status).toBe(
      204,
    );
    const { entries } = await t.json<{ entries: Entry[] }>(
      t.request(`/api/v1/entries?personId=${jana.id}`),
    );
    const log = entries[0]!.bodyMd.split('\n');
    expect(log).toEqual(
      expect.arrayContaining([
        '- Name geändert: Jana Berger → Jana Bergmann',
        '- Spitzname geändert: Jani → —',
        '- Geburtstag geändert: 12.03.1980 → —',
        '- „Wer ist das“ geändert: Einkauf bei Northwind → Leitet den Einkauf',
        '- Rolle geändert: Einkauf → Leitung Einkauf',
      ]),
    );
  });

  it('never loses a birthday to one it cannot read', async () => {
    const jana = await person('Jana', 'Berger', { birthday: '--03-12' });
    const dav = await davClient();
    const url = `/dav/addressbooks/contacts/${jana.id}.vcf`;
    const get = await dav('GET', url);
    const edited = unfold(await get.text())
      .map((l) => (l.startsWith('BDAY') ? 'BDAY;VALUE=text:circa 1980' : l))
      .join('\r\n');
    const put = await dav('PUT', url, edited, { 'if-match': get.headers.get('etag')! });
    expect(put.status).toBe(204);
    // The phone has to fetch the card again, with the birthday the app kept.
    expect(put.headers.get('etag')).toBeNull();
    expect((await t.json<Person>(t.request(`/api/v1/people/${jana.id}`))).birthday).toBe('--03-12');
    const { entries } = await t.json<{ entries: Entry[] }>(
      t.request(`/api/v1/entries?personId=${jana.id}`),
    );
    expect(entries[0]!.bodyMd).toBe(
      '- Geburtstag vom Gerät nicht lesbar („circa 1980“), hier behalten: 12.03.',
    );
  });

  it('tells the Today page about contacts deleted on the phone until dismissed', async () => {
    const jana = await person('Jana', 'Berger');
    const tom = await person('Tom', 'Weiß');
    const lea = await person('Lea', 'Sommer', {}, t.privateSpace);
    const today = (query = '') =>
      t.json<{ syncDeletions: { count: number; purgeAt: string } | null }>(
        t.request(`/api/v1/today${query}`),
      );
    const dav = await davClient();
    const remove = (id: string) => dav('DELETE', `/dav/addressbooks/contacts/${id}.vcf`);

    // Deleting in the app is no news.
    await t.request(`/api/v1/people/${tom.id}`, { method: 'DELETE' });
    expect((await today()).syncDeletions).toBeNull();

    expect((await remove(jana.id)).status).toBe(204);
    expect((await remove(lea.id)).status).toBe(204);
    const notice = (await today()).syncDeletions!;
    expect(notice.count).toBe(2);
    const [trashed] = (await t.json<{ items: TrashItem[] }>(t.request('/api/v1/trash'))).items
      .filter((i) => i.kind === 'person' && i.id !== tom.id)
      .sort((a, b) => a.purgeAt.localeCompare(b.purgeAt));
    expect(notice.purgeAt).toBe(trashed!.purgeAt);
    expect((await today(`?spaceId=${t.privateSpace}`)).syncDeletions?.count).toBe(1);

    // Restored people do not count; a dismissed notice stays away until the next one.
    await t.request(`/api/v1/trash/person/${lea.id}/restore`, { method: 'POST' });
    expect((await today()).syncDeletions?.count).toBe(1);
    const dismissed = await t.request('/api/v1/today/sync-deletions/dismiss', { method: 'POST' });
    expect(dismissed.status).toBe(204);
    expect((await today()).syncDeletions).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect((await remove(lea.id)).status).toBe(204);
    expect((await today()).syncDeletions?.count).toBe(1);
  });
});

describe('CardDAV keeps address books apart (0.3.5)', () => {
  const SYNC = (token: string) =>
    `<d:sync-collection xmlns:d="DAV:"><d:sync-token>${token}</d:sync-token><d:sync-level>1</d:sync-level><d:prop><d:getetag/></d:prop></d:sync-collection>`;
  const tokenOf = (xml: string) => /<d:sync-token>([^<]+)<\/d:sync-token>/.exec(xml)![1]!;
  const href = (id: string) => `/dav/addressbooks/contacts/${id}.vcf`;
  const removed = (id: string) =>
    `<d:href>${href(id)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status>`;

  /** A client of these spaces with its current sync token. */
  async function syncing(spaceIds: string[] | null) {
    const dav = await davClient(spaceIds);
    const report = async (token: string) => {
      const res = await dav('REPORT', '/dav/addressbooks/contacts/', SYNC(token));
      return { status: res.status, xml: await res.text() };
    };
    let token = tokenOf((await report('')).xml);
    return {
      dav,
      report,
      /** Changes since the last call. */
      async changes() {
        const { xml } = await report(token);
        token = tokenOf(xml);
        return xml;
      },
      get token() {
        return token;
      },
    };
  }

  it('reports no cards of other spaces, only cards that left this address book', async () => {
    const paul = await person('Paul', 'Privat', {}, t.privateSpace);
    const mia = await person('Mia', 'Moved', {}, t.privateSpace);
    const tom = await person('Tom', 'Weber');
    const privat = await syncing([t.privateSpace]);
    const business = await syncing([t.businessSpace]);

    // Changes in the business space: the private address book learns nothing.
    await patch(`/people/${tom.id}`, { lastName: 'Weber-Klein' });
    const ben = await person('Ben', 'Business');
    await t.request(`/api/v1/people/${ben.id}`, { method: 'DELETE' });
    expect(hrefs(await privat.changes())).toEqual([]);

    // Moved to business: gone from the private book, new in the business book.
    await patch(`/people/${mia.id}`, { spaceId: t.businessSpace });
    await t.request(`/api/v1/people/${paul.id}`, { method: 'DELETE' });
    const privateChanges = await privat.changes();
    expect(privateChanges).toContain(removed(mia.id));
    expect(privateChanges).toContain(removed(paul.id));
    expect(hrefs(privateChanges).sort()).toEqual([href(mia.id), href(paul.id)].sort());

    const businessChanges = await business.changes();
    expect(businessChanges).toContain(`<d:href>${href(mia.id)}</d:href><d:propstat>`);
    expect(businessChanges).not.toContain(paul.id);
    expect(businessChanges).toContain(`<d:href>${href(tom.id)}</d:href><d:propstat>`);
  });

  it('a new card from the phone never replaces a card of another space', async () => {
    const jana = await person('Jana', 'Berger');
    const business = await davClient([t.businessSpace]);
    const privat = await davClient([t.privateSpace]);
    const card = ['BEGIN:VCARD', 'VERSION:3.0', 'N:Neu;Nora;;;', 'FN:Nora Neu', 'END:VCARD', ''];
    const res = await privat('PUT', href(jana.id), card.join('\r\n'));
    expect(res.status).toBe(409);
    expect((await business('GET', href(jana.id))).status).toBe(200);
    const { people } = await t.json<{ people: Person[] }>(t.request('/api/v1/people'));
    expect(people.map((p) => p.id)).toEqual([jana.id]);
  });

  it('reuses the name of a deleted card and still tells the old address book', async () => {
    const tom = await person('Tom', 'Weber');
    const business = await syncing([t.businessSpace]);
    const privat = await syncing([t.privateSpace]);
    await t.request(`/api/v1/people/${tom.id}`, { method: 'DELETE' });

    const card = ['BEGIN:VCARD', 'VERSION:3.0', 'N:Neu;Nora;;;', 'FN:Nora Neu', 'END:VCARD', ''];
    const res = await privat.dav('PUT', href(tom.id), card.join('\r\n'), {
      'if-none-match': '*',
    });
    expect(res.status).toBe(201);
    expect(await business.changes()).toContain(removed(tom.id));
    expect(await privat.changes()).toContain(`<d:href>${href(tom.id)}</d:href><d:propstat>`);
  });

  it('sync tokens belong to one instance; older tokens sync everything once', async () => {
    await person('Jana', 'Berger');
    const client = await syncing(null);
    expect((await client.report(client.token)).status).toBe(207);

    // A token from before 0.3.5 (number only) or from another instance.
    for (const token of [
      'http://localhost:3000/dav/sync/1',
      'http://localhost:3000/dav/sync/abcdef123456-1',
    ]) {
      const res = await client.report(token);
      expect(res.status).toBe(403);
      expect(res.xml).toContain('valid-sync-token');
    }

    // The id is not exported and an import keeps it; a new instance has another one.
    expect(instanceSetting(DAV_INSTANCE_SETTING)).toBe(true);
    t.db.delete(settings).where(eq(settings.key, DAV_INSTANCE_SETTING)).run();
    expect((await client.report(client.token)).status).toBe(403);
    const getctag = await (
      await client.dav('PROPFIND', '/dav/addressbooks/contacts/', PROPFIND('<cs:getctag/>'))
    ).text();
    expect(getctag).toMatch(/<cs:getctag>[0-9a-f]+-\d+<\/cs:getctag>/);
  });

  it('waits after too many wrong passwords, even with the right one, and logs no user name', async () => {
    const created = await appPassword();
    const info = vi.spyOn(log, 'info');
    const wrong = client(created.username, 'wrong-wrong-wrong-wrong');
    for (let i = 0; i < 20; i++) expect((await wrong('PROPFIND', '/dav/')).status).toBe(401);
    expect((await wrong('PROPFIND', '/dav/')).status).toBe(429);
    const right = client(created.username, created.password);
    const blocked = await right('PROPFIND', '/dav/');
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(info.mock.calls.flat().join('\n')).not.toContain(created.username);
    info.mockRestore();
  });

  it('two changes to one card at the same time: one wins, the other has to fetch first', async () => {
    const jana = await person('Jana', 'Berger');
    const dav = await davClient();
    const etag = (await dav('GET', href(jana.id))).headers.get('etag')!;
    // A photo makes the server wait (image processing) in the middle of a change.
    const jpeg = (
      await sharp({ create: { width: 40, height: 40, channels: 3, background: '#3a3' } })
        .jpeg()
        .toBuffer()
    ).toString('base64');
    const edit = (nickname: string) =>
      dav(
        'PUT',
        href(jana.id),
        [
          'BEGIN:VCARD',
          'VERSION:3.0',
          `UID:${jana.id}`,
          'N:Berger;Jana;;;',
          'FN:Jana Berger',
          `NICKNAME:${nickname}`,
          `PHOTO;ENCODING=b;TYPE=JPEG:${jpeg}`,
          'END:VCARD',
          '',
        ].join('\r\n'),
        { 'if-match': etag },
      );
    const names = ['Jani', 'Janne'];
    const statuses = (await Promise.all(names.map(edit))).map((r) => r.status);
    expect([...statuses].sort()).toEqual([204, 412]);
    const after = await t.json<Person>(t.request(`/api/v1/people/${jana.id}`));
    expect(after.nickname).toBe(names[statuses.indexOf(204)]);
  });

  it('a purged person leaves no vCard text and no unknown lines, but devices still learn of the deletion (0.3.7)', async () => {
    const jana = await person('Jana', 'Berger');
    const client = await syncing(null);
    // Lines a phone sent that the app has no field for.
    t.db.insert(davExtras).values({ personId: jana.id, lines: 'X-SECRET:geheim' }).run();
    await t.request(`/api/v1/people/${jana.id}`, { method: 'DELETE' });
    await client.changes();
    const row = () => t.db.select().from(davCards).where(eq(davCards.personId, jana.id)).get();
    // In the trash, the card is a tombstone; the person can still come back.
    expect(row()?.deleted).toBe(true);

    await t.request(`/api/v1/trash/person/${jana.id}`, { method: 'DELETE' });

    const tombstone = row()!;
    expect(tombstone).toMatchObject({ deleted: true, vcard: '', etag: '', photoFileId: null });
    expect(JSON.stringify(tombstone)).not.toContain('Berger');
    expect(t.db.select().from(davExtras).where(eq(davExtras.personId, jana.id)).all()).toEqual([]);
    // Still in the book of its space, so every device learns it is gone.
    expect(tombstone.spaceHistory).toContain(t.businessSpace);
  });

  it('a device that was offline during the deletion and the purge still gets the removal (0.3.7)', async () => {
    const jana = await person('Jana', 'Berger');
    const phone = await syncing(null);
    const before = phone.token;
    await t.request(`/api/v1/people/${jana.id}`, { method: 'DELETE' });
    await t.request(`/api/v1/trash/person/${jana.id}`, { method: 'DELETE' });
    const res = await phone.report(before);
    expect(res.status).toBe(207);
    expect(res.xml).toContain(
      `<d:href>${href(jana.id)}</d:href><d:status>HTTP/1.1 404 Not Found</d:status>`,
    );
  });

  it('empties leftovers of people purged before 0.3.7 with the daily clean-up (0.3.7)', async () => {
    const jana = await person('Jana', 'Berger');
    await syncing(null);
    await t.request(`/api/v1/people/${jana.id}`, { method: 'DELETE' });
    // The state older versions left: person row gone, card text and extras still there.
    t.db.insert(davExtras).values({ personId: jana.id, lines: 'X-SECRET:geheim' }).run();
    t.db
      .update(davCards)
      .set({ vcard: 'BEGIN:VCARD\nFN:Jana Berger\nEND:VCARD' })
      .where(eq(davCards.personId, jana.id))
      .run();
    t.db.$client.pragma('foreign_keys = OFF');
    t.db.delete(people).where(eq(people.id, jana.id)).run();
    t.db.$client.pragma('foreign_keys = ON');

    await purgeExpired(t.db, t.dataDir);
    expect(t.db.select().from(davCards).where(eq(davCards.personId, jana.id)).get()).toMatchObject({
      deleted: true,
      vcard: '',
    });
    expect(t.db.select().from(davExtras).all()).toEqual([]);
    // A card of a person who is still there is left alone.
    const tom = await person('Tom', 'Weber');
    await purgeExpired(t.db, t.dataDir);
    expect(
      t.db.select().from(davCards).where(eq(davCards.personId, tom.id)).get()?.vcard,
    ).toContain('Weber');
  });
});
