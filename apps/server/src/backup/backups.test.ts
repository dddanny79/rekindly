import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { BackupSettings, BackupStatus, Person, TodayResponse } from '@app/shared';
import { davInstance } from '../dav/sync-token';
import { settings as settingsTable } from '../db/schema';
import { createSignedInApp } from '../test/helpers';
import { backupDue, runBackup, runDueBackup } from './backups';
import { isBackupFile } from './crypto';

type App = Awaited<ReturnType<typeof createSignedInApp>>;
const cleanups: (() => void)[] = [];
afterEach(() => cleanups.splice(0).forEach((fn) => fn()));

/** The instance id of every test app, so that fixtures can carry "their" backups' names. */
const TEST_ID = '0123456789ab';

async function app() {
  const t = await createSignedInApp();
  cleanups.push(() => t.cleanup());
  t.db
    .insert(settingsTable)
    .values({ key: 'dav.instance', value: TEST_ID })
    .onConflictDoNothing()
    .run();
  return t;
}

const body = (req: IncomingMessage) =>
  new Promise<Buffer>((resolve) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
  });

async function listen(server: Server) {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  cleanups.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A tiny WebDAV server (Basic auth "backup:secret", one folder /dav/backups/). */
async function webdavServer() {
  const files = new Map<string, Buffer>();
  let folder = false;
  /** Misbehaviour on demand. */
  const hooks = {
    /** What a PUT stores and answers instead of the normal behaviour. */
    put: null as null | ((data: Buffer) => { store: Buffer | null; status: number }),
    /** The next n listings fail with HTTP 503. */
    listFailures: 0,
    /** List files without a size (none) or with size 0 (zero) instead of the real one. */
    listSize: null as null | 'none' | 'zero',
    /** Status for DELETE (the file stays) instead of 204. */
    deleteStatus: null as number | null,
  };
  const server = createServer(async (req, res) => {
    const data = await body(req);
    if (req.headers.authorization !== `Basic ${Buffer.from('backup:secret').toString('base64')}`) {
      res.writeHead(401).end();
      return;
    }
    const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname);
    const name = path.replace('/dav/backups/', '');
    if (req.method === 'MKCOL') {
      folder = true;
      res.writeHead(201).end();
    } else if (req.method === 'PUT') {
      if (!folder) return void res.writeHead(409).end();
      const outcome = hooks.put?.(data) ?? { store: data, status: 201 };
      if (outcome.store) files.set(name, outcome.store);
      res.writeHead(outcome.status).end();
    } else if (req.method === 'PROPFIND') {
      if (!folder) return void res.writeHead(404).end();
      if (hooks.listFailures > 0) {
        hooks.listFailures -= 1;
        return void res.writeHead(503).end();
      }
      const items = [...files].map(
        ([n, d]) =>
          `<d:response><d:href>/dav/backups/${encodeURIComponent(n)}</d:href><d:propstat><d:prop>${hooks.listSize === 'none' ? '' : `<d:getcontentlength>${hooks.listSize === 'zero' ? 0 : d.length}</d:getcontentlength>`}<d:getlastmodified>Mon, 12 Oct 2026 01:00:00 GMT</d:getlastmodified></d:prop></d:propstat></d:response>`,
      );
      res
        .writeHead(207, { 'content-type': 'application/xml' })
        .end(
          `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"><d:response><d:href>/dav/backups/</d:href></d:response>${items.join('')}</d:multistatus>`,
        );
    } else if (req.method === 'GET') {
      const file = files.get(name);
      if (!file) return void res.writeHead(404).end();
      res.writeHead(200).end(file);
    } else if (req.method === 'DELETE') {
      if (hooks.deleteStatus) return void res.writeHead(hooks.deleteStatus).end();
      files.delete(name);
      res.writeHead(204).end();
    } else res.writeHead(405).end();
  });
  const origin = await listen(server);
  return { url: `${origin}/dav/backups/`, files, hooks };
}

/** A tiny S3 server (path style, bucket "b"); only checks that requests are signed. */
async function s3Server() {
  const objects = new Map<string, Buffer>();
  const server = createServer(async (req, res) => {
    const data = await body(req);
    const auth = req.headers.authorization ?? '';
    if (!auth.startsWith('AWS4-HMAC-SHA256 Credential=AKIDTEST/') || !req.headers['x-amz-date']) {
      return void res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>');
    }
    const url = new URL(req.url!, 'http://x');
    const key = decodeURIComponent(url.pathname.replace(/^\/b\/?/, ''));
    if (req.method === 'GET' && url.searchParams.get('list-type') === '2') {
      const prefix = url.searchParams.get('prefix') ?? '';
      const contents = [...objects]
        .filter(([k]) => k.startsWith(prefix))
        .map(
          ([k, d]) =>
            `<Contents><Key>${k}</Key><Size>${d.length}</Size><LastModified>2026-10-12T01:00:00.000Z</LastModified></Contents>`,
        );
      return void res
        .writeHead(200, { 'content-type': 'application/xml' })
        .end(
          `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${contents.join('')}</ListBucketResult>`,
        );
    }
    if (req.method === 'PUT') {
      objects.set(key, data);
      return void res.writeHead(200).end();
    }
    if (req.method === 'GET') {
      const object = objects.get(key);
      return void (object ? res.writeHead(200).end(object) : res.writeHead(404).end());
    }
    if (req.method === 'DELETE') {
      objects.delete(key);
      return void res.writeHead(204).end();
    }
    res.writeHead(405).end();
  });
  return { endpoint: await listen(server), objects };
}

const PASSPHRASE = 'lange genug und geheim';

async function configure(
  t: App,
  target: Record<string, unknown>,
  extra: Record<string, unknown> = {},
) {
  return t.json<BackupSettings>(
    t.request('/api/v1/backup', {
      method: 'PUT',
      json: { enabled: true, hour: 3, keep: 14, passphrase: PASSPHRASE, ...target, ...extra },
    }),
  );
}

async function filled() {
  const t = await app();
  const spaces = await t.json<{ spaces: { id: string }[] }>(t.request('/api/v1/spaces'));
  await t.json<Person>(
    t.request('/api/v1/people', {
      method: 'POST',
      json: { spaceId: spaces.spaces[0]!.id, firstName: 'Jana', lastName: 'Geheim' },
    }),
    201,
  );
  return t;
}

describe('automatic backups', () => {
  it('backs up to WebDAV, encrypted, keeps only the newest and restores (acceptance)', async () => {
    const dav = await webdavServer();
    const source = await filled();
    const settings = await configure(source, {
      kind: 'webdav',
      webdav: { url: dav.url, username: 'backup', password: 'secret' },
    });
    expect(settings).toMatchObject({ configured: true, enabled: true, hasPassphrase: true });
    expect(JSON.stringify(settings)).not.toContain('secret');
    expect((await source.request('/api/v1/backup/test', { method: 'POST' })).status).toBe(204);

    // Old backups at the target, some named before the rename or before instance ids: the
    // new one joins them. This server already has six days of its own, so with today's it
    // has seven and the old names count as its own, too; what falls out of the 7 daily /
    // 4 weekly / 6 monthly rule goes (details in retention.test.ts). A file that is not one
    // of our backups stays.
    const old = Array.from(
      { length: 12 },
      (_, i) =>
        `${i % 2 ? 'personengedaechtnis' : 'rekindly'}-2025-01-${String(i + 1).padStart(2, '0')}T03-00-00Z.backup`,
    );
    const own = Array.from(
      { length: 6 },
      (_, i) => `rekindly-2025-01-${13 + i}T03-00-00Z-${TEST_ID}.backup`,
    );
    [...old, ...own].forEach((name) => dav.files.set(name, Buffer.from('old')));
    dav.files.set('rekindly-connection-test.txt', Buffer.from('keep me'));
    const status = await source.json<BackupStatus>(
      source.request('/api/v1/backup/run', { method: 'POST' }),
    );
    expect(status).toMatchObject({ lastError: null, rotationError: null, rotationPausedAt: null });
    expect(status.lastFile).toMatch(
      /^rekindly-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z-[0-9a-f]{12}\.backup$/,
    );
    const left = new Set(dav.files.keys());
    expect(left.has(status.lastFile!)).toBe(true);
    expect(left.has('rekindly-connection-test.txt')).toBe(true);
    expect(own.every((name) => left.has(name))).toBe(true);
    // The oldest old names are in no period worth keeping.
    expect(old.slice(0, 4).some((name) => left.has(name))).toBe(false);
    const file = dav.files.get(status.lastFile!)!;
    expect(isBackupFile(file)).toBe(true);
    expect(file.includes(Buffer.from('Geheim'))).toBe(false);

    // Restore into a new, empty instance from the target.
    const target = await app();
    await configure(target, {
      kind: 'webdav',
      webdav: { url: dav.url, username: 'backup', password: 'secret' },
    });
    const { files } = await target.json<{ files: { name: string }[] }>(
      target.request('/api/v1/backup/files'),
    );
    expect(files[0]!.name).toBe(status.lastFile);
    const wrong = await target.request('/api/v1/backup/restore', {
      method: 'POST',
      json: { name: status.lastFile, passphrase: 'falsch falsch' },
    });
    expect(wrong.status).toBe(400);
    expect(await wrong.json()).toEqual({ error: 'wrong_passphrase' });
    const restored = await target.json<{ imported: { people: number } }>(
      target.request('/api/v1/backup/restore', {
        method: 'POST',
        json: { name: status.lastFile, passphrase: PASSPHRASE },
      }),
    );
    expect(restored.imported.people).toBe(1);
    const { people } = await target.json<{ people: { displayName: string }[] }>(
      target.request('/api/v1/people'),
    );
    expect(people.map((p) => p.displayName)).toEqual(['Jana Geheim']);
    // The restored instance keeps its own backup configuration.
    expect((await target.json<BackupSettings>(target.request('/api/v1/backup'))).configured).toBe(
      true,
    );
  });

  it('backs up to S3 and restores an uploaded backup file with its password', async () => {
    const s3 = await s3Server();
    const source = await filled();
    await configure(source, {
      kind: 's3',
      s3: {
        endpoint: s3.endpoint,
        region: 'eu-central',
        bucket: 'b',
        prefix: 'pg/',
        accessKeyId: 'AKIDTEST',
        secretAccessKey: 'shh',
      },
    });
    const status = await source.json<BackupStatus>(
      source.request('/api/v1/backup/run', { method: 'POST' }),
    );
    expect(status.lastError).toBeNull();
    const key = `pg/${status.lastFile}`;
    expect([...s3.objects.keys()]).toEqual([key]);

    const target = await app();
    const upload = (passphrase: string) =>
      target.request('/api/v1/import', {
        method: 'POST',
        body: new Uint8Array(s3.objects.get(key)!),
        headers: {
          'content-type': 'application/octet-stream',
          'x-backup-passphrase': encodeURIComponent(passphrase),
        },
      });
    expect((await upload('falsch falsch')).status).toBe(400);
    const res = await upload(PASSPHRASE);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { imported: { people: number } }).imported.people).toBe(1);
  });

  it('shows a failed backup on the Today page and keeps credentials out of exports', async () => {
    const t = await filled();
    await configure(t, {
      kind: 'webdav',
      webdav: { url: 'http://127.0.0.1:9/nowhere/', username: 'x', password: 'y' },
    });
    const test = await t.request('/api/v1/backup/test', { method: 'POST' });
    expect(test.status).toBe(502);
    expect(await test.json()).toMatchObject({
      error: 'backup_target_failed',
      detail: expect.any(String),
    });
    const status = await t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));
    expect(status.lastError).toBeTruthy();
    const today = await t.json<TodayResponse>(t.request('/api/v1/today'));
    expect(today.backup).toMatchObject({ state: 'failed' });

    const exported = await t.json<{ data: { settings: { key: string }[] } }>(
      t.request('/api/v1/export/json'),
    );
    expect(exported.data.settings.map((s) => s.key)).not.toContain('backup.config');
    expect(JSON.stringify(exported)).not.toContain('nowhere');
  });

  it('requires a backup password and a target', async () => {
    const t = await app();
    const put = (json: unknown) => t.request('/api/v1/backup', { method: 'PUT', json });
    const base = { enabled: true, kind: 'webdav', hour: 3, keep: 14 };
    expect(
      (await put({ ...base, webdav: { url: 'http://x/', username: 'a', password: 'b' } })).status,
    ).toBe(400);
    expect((await put({ ...base, passphrase: PASSPHRASE })).status).toBe(400);
    expect(
      (
        await put({
          ...base,
          passphrase: 'kurz',
          webdav: { url: 'http://x/', username: 'a', password: 'b' },
        })
      ).status,
    ).toBe(400);
  });
});

describe('rotation stops after a much smaller backup (0.3.10)', () => {
  const webdav = (url: string) => ({
    kind: 'webdav',
    webdav: { url, username: 'backup', password: 'secret' },
  });
  const daysAgo = (n: number) =>
    `rekindly-${new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10)}T03-00-00Z-${TEST_ID}.backup`;
  /** Backups of a fictional big instance: 200 KB each, one per day for the last 30 days. */
  const bigHistory = (dav: { files: Map<string, Buffer> }) =>
    Array.from({ length: 30 }, (_, i) => dav.files.set(daysAgo(i + 1), Buffer.alloc(200_000, 1)));

  it('keeps every backup, says so on Today, and goes on once it is cleared', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    bigHistory(dav);
    const before = dav.files.size;

    // The new backup (a few KB) is far smaller than the one before: nothing is removed.
    const status = await t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));
    expect(status.lastError).toBeNull();
    expect(dav.files.size).toBe(before + 1);
    expect(status.rotationPausedAt).toBeTruthy();
    expect(status.rotationReferenceSize).toBe(200_000);
    const warning = (await t.json<TodayResponse>(t.request('/api/v1/today'))).backup;
    expect(warning).toMatchObject({ state: 'paused' });

    // Time passes: the small backup is now the newest one before the next run.
    const older = (name: string, minutes: number) => {
      const data = dav.files.get(name)!;
      dav.files.delete(name);
      const at = new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/, 'Z');
      dav.files.set(`rekindly-${at.replace(/:/g, '-')}-${TEST_ID}.backup`, data);
    };
    older(status.lastFile!, 120);
    // The next run is small again: compared with the size from before, still paused.
    const second = await t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));
    expect(second.rotationPausedAt).toBe(status.rotationPausedAt);
    expect(dav.files.size).toBe(before + 2);
    older(second.lastFile!, 60);
    // Someone confirms that the smaller size is right: rotation resumes with the next run.
    const resumed = await t.json<BackupStatus>(
      t.request('/api/v1/backup/rotation/resume', { method: 'POST' }),
    );
    expect(resumed.rotationPausedAt).toBeNull();
    expect((await t.json<TodayResponse>(t.request('/api/v1/today'))).backup).toBeNull();
    const third = await t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));
    expect(third.rotationPausedAt).toBeNull();
    expect(dav.files.size).toBeLessThan(before);
  });

  it('rotates normally when the new backup is about as big as the last one', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    // The "last" backup is a bit larger than the real one: 90 % is not "much smaller".
    const probe = await t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));
    dav.files.clear();
    dav.files.set(daysAgo(1), Buffer.alloc(Math.round(probe.lastSize! / 0.9), 1));
    for (let i = 2; i <= 40; i += 1) dav.files.set(daysAgo(i), Buffer.alloc(10, 1));
    const status = await t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));
    expect(status.rotationPausedAt).toBeNull();
    expect(dav.files.size).toBeLessThan(41);
  });

  it('ignores the size of tiny backups (an almost empty instance)', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    dav.files.set(daysAgo(1), Buffer.alloc(3_000, 1));
    for (let i = 2; i <= 40; i += 1) dav.files.set(daysAgo(i), Buffer.alloc(10, 1));
    const status = await t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));
    expect(status.rotationPausedAt).toBeNull();
    expect(dav.files.size).toBeLessThan(41);
  });
});

describe('rotation never loses good backups (0.3.10)', () => {
  const webdav = (url: string) => ({
    kind: 'webdav',
    webdav: { url, username: 'backup', password: 'secret' },
  });
  const stamp = (daysBack: number) =>
    new Date(Date.now() - daysBack * 86_400_000)
      .toISOString()
      .replace(/\.\d+Z$/, 'Z')
      .replace(/:/g, '-')
      .replace(/T\d\d-\d\d-\d\d/, 'T03-00-00');
  const plain = (daysBack: number) => `rekindly-${stamp(daysBack)}-${TEST_ID}.backup`;
  const legacy = (daysBack: number) => `rekindly-${stamp(daysBack)}.backup`;
  const withId = (daysBack: number, id: string) => `rekindly-${stamp(daysBack)}-${id}.backup`;
  const history = (
    dav: { files: Map<string, Buffer> },
    name: (n: number) => string,
    days = 30,
    size = 200_000,
  ) => Array.from({ length: days }, (_, i) => dav.files.set(name(i + 1), Buffer.alloc(size, 1)));
  const setStatus = (t: App, patch: Partial<BackupStatus>) => {
    const row = t.db
      .select()
      .from(settingsTable)
      .where(eq(settingsTable.key, 'backup.status'))
      .get();
    const value = { ...((row?.value as object) ?? {}), ...patch };
    t.db
      .insert(settingsTable)
      .values({ key: 'backup.status', value })
      .onConflictDoUpdate({ target: settingsTable.key, set: { value } })
      .run();
  };
  const run = (t: App) => t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));

  it('B1: a failed run does not hide a data loss from the size check', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    history(dav, plain);
    const history30 = new Set(dav.files.keys());
    // The last good backup was big; then the data is gone and the next run's listing fails.
    setStatus(t, { lastSize: 200_000, lastSuccessAt: new Date().toISOString() });
    dav.hooks.listFailures = 1;
    const failed = await run(t);
    expect(failed.lastError).toBeTruthy();
    // The file of the failed run stays behind (it is complete, only the answer failed); an
    // hour later the retry has its own name.
    const leftover = [...dav.files.keys()].find((n) => !history30.has(n))!;
    const data = dav.files.get(leftover)!;
    dav.files.delete(leftover);
    dav.files.set(`rekindly-${stamp(0).slice(0, 10)}T00-00-01Z.backup`, data);
    const files = dav.files.size;
    // The hourly retry compares with the last good size, not with the file the failure left.
    const retry = await run(t);
    expect(retry.rotationPausedAt).toBeTruthy();
    expect(dav.files.size).toBeGreaterThanOrEqual(files);
  });

  it('B2: deletes nothing unless the new file is at the target with the size it was sent', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    history(dav, plain);
    const before = new Set(dav.files.keys());
    // The server says 201 but keeps only a piece.
    dav.hooks.put = (data) => ({ store: data.subarray(0, 100), status: 201 });
    const short = await run(t);
    expect(short.lastError).toBeTruthy();
    // Nothing of the good history is gone, and the broken piece is cleaned up.
    expect(new Set(dav.files.keys())).toEqual(before);

    // An upload that fails halfway and leaves a piece behind.
    dav.hooks.put = (data) => ({ store: data.subarray(0, 50), status: 500 });
    expect((await run(t)).lastError).toBeTruthy();
    expect(new Set(dav.files.keys())).toEqual(before);
  });

  it('B2: a wrong clock never deletes the backup that was just made', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    history(dav, plain, 300, 10);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2020-05-05T03:00:00Z'));
    try {
      const status = await run(t);
      expect(dav.files.has(status.lastFile!)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("B3/B5: file names carry the instance; other instances' files are never touched or compared", async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const mine = davInstance(t.db);
    expect(mine).toMatch(/^[0-9a-f]{12}$/);
    // Another instance shares the folder: many, much bigger backups.
    history(dav, (n) => withId(n, 'aaaaaaaaaaaa'));
    const foreign = new Set(dav.files.keys());
    const status = await run(t);
    expect(status.lastError).toBeNull();
    expect(status.lastFile).toContain(`-${mine}.backup`);
    // Not a "much smaller" backup compared with the other instance's, and nothing of it gone.
    expect(status.rotationPausedAt).toBeNull();
    expect([...foreign].every((name) => dav.files.has(name))).toBe(true);

    // Old names without an id are left alone as soon as another instance is in the folder.
    dav.files.set(legacy(40), Buffer.alloc(10));
    dav.files.set(legacy(41), Buffer.alloc(10));
    await run(t);
    expect(dav.files.has(legacy(40))).toBe(true);
    expect(dav.files.has(legacy(41))).toBe(true);
  });

  it('B3/B5: old names without an id rotate once this instance has its own days and nobody else uses the folder', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    history(dav, legacy, 40, 10);
    history(dav, plain, 7, 10);
    const before = dav.files.size;
    expect((await run(t)).lastError).toBeNull();
    expect(dav.files.size).toBeLessThan(before);
  });

  it('B3: an empty instance neither backs itself up on schedule nor rotates', async () => {
    const dav = await webdavServer();
    const t = await app();
    await configure(t, webdav(dav.url), { hour: 0 });
    history(dav, plain, 30, 10);
    const before = dav.files.size;
    expect(await runDueBackup({ db: t.db, dataDir: t.dataDir, key: t.deps.secretKey() })).toBe(
      false,
    );
    expect(dav.files.size).toBe(before);
    // A backup the user asks for is made, but nothing is rotated out.
    expect((await run(t)).lastError).toBeNull();
    expect(dav.files.size).toBe(before + 1);
  });

  it('B4: a "keep N" above the old default of 14 is honoured until the settings are saved', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const stored = t.db
      .select()
      .from(settingsTable)
      .where(eq(settingsTable.key, 'backup.config'))
      .get()!;
    t.db
      .update(settingsTable)
      .set({ value: { ...(stored.value as object), keep: 30 } })
      .where(eq(settingsTable.key, 'backup.config'))
      .run();
    history(dav, plain, 40, 10);
    expect((await t.json<BackupSettings>(t.request('/api/v1/backup'))).legacyKeep).toBe(30);
    await run(t);
    // The newest 30 (of 41) stay next to what 7/4/6 keeps.
    const kept = [...dav.files.keys()].sort().reverse();
    expect(kept.length).toBeGreaterThanOrEqual(30);
    expect(dav.files.has(plain(28))).toBe(true);

    // Saving the settings ends it.
    const saved = await configure(t, webdav(dav.url));
    expect(saved.legacyKeep).toBeNull();
    await run(t);
    expect(dav.files.size).toBeLessThan(20);
  });

  it('N1: refused deletes do not make a successful backup a failed one', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    history(dav, plain, 40, 10);
    dav.hooks.deleteStatus = 403;
    const status = await run(t);
    expect(status.lastError).toBeNull();
    expect(status.lastSuccessAt).toBeTruthy();
    expect(status.rotationError).toMatch(/403/);
    // Not due again today: no re-upload every hour.
    const config = { enabled: true, hour: 0 };
    expect(backupDue(config, status)).toBe(false);
    // Deleting works again: the problem is gone from the status.
    dav.hooks.deleteStatus = null;
    expect((await run(t)).rotationError).toBeNull();
  });

  it('N2/N3: the pause is part of the settings and ends with a change of target', async () => {
    const dav = await webdavServer();
    const other = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    history(dav, plain);
    const paused = await run(t);
    expect(paused.rotationPausedAt).toBeTruthy();
    expect((await t.json<BackupSettings>(t.request('/api/v1/backup'))).status).toMatchObject({
      rotationPausedAt: paused.rotationPausedAt,
    });
    // Same target, other password or hour: still paused.
    const same = await configure(t, webdav(dav.url), { hour: 5 });
    expect(same.status.rotationPausedAt).toBeTruthy();
    // Another target: nothing there is smaller.
    const moved = await configure(t, webdav(other.url));
    expect(moved.status.rotationPausedAt).toBeNull();
    expect(moved.status.rotationReferenceSize).toBeNull();
  });

  it('N4: a backup too big to restore is refused when it is made, with a clear error', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const status = await runBackup({
      db: t.db,
      dataDir: t.dataDir,
      key: t.deps.secretKey(),
      maxUnpackedBytes: 1000,
    });
    expect(status.lastError).toMatch(/too large|too big/i);
    expect([...dav.files.keys()]).toEqual([]);
  });
});

describe('last backup fixes (0.3.10)', () => {
  const webdav = (url: string) => ({
    kind: 'webdav',
    webdav: { url, username: 'backup', password: 'secret' },
  });
  const stamp = (daysBack: number) =>
    new Date(Date.now() - daysBack * 86_400_000)
      .toISOString()
      .replace(/\.\d+Z$/, 'Z')
      .replace(/:/g, '-')
      .replace(/T\d\d-\d\d-\d\d/, 'T03-00-00');
  const plain = (n: number) => `rekindly-${stamp(n)}.backup`;
  const withId = (n: number, id: string) => `rekindly-${stamp(n)}-${id}.backup`;
  const run = (t: App) => t.json<BackupStatus>(t.request('/api/v1/backup/run', { method: 'POST' }));
  const storedConfig = (t: App) =>
    t.db.select().from(settingsTable).where(eq(settingsTable.key, 'backup.config')).get()!
      .value as { keep?: number };

  it('R1: a number to keep is always stored, so an older version after a downgrade keeps its default', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    expect(storedConfig(t).keep).toBe(14);

    // Settings saved by this branch before the number was written: made up for on the next run.
    const row = t.db
      .select()
      .from(settingsTable)
      .where(eq(settingsTable.key, 'backup.config'))
      .get()!;
    const without = { ...(row.value as { keep?: number }) };
    delete without.keep;
    t.db
      .update(settingsTable)
      .set({ value: without })
      .where(eq(settingsTable.key, 'backup.config'))
      .run();
    expect(storedConfig(t).keep).toBeUndefined();
    await run(t);
    expect(storedConfig(t).keep).toBe(14);

    // A "keep 30" from before stays what it is until saved again, then it is 14.
    t.db
      .update(settingsTable)
      .set({ value: { ...(row.value as object), keep: 30 } })
      .where(eq(settingsTable.key, 'backup.config'))
      .run();
    await run(t);
    expect(storedConfig(t).keep).toBe(30);
    await configure(t, webdav(dav.url));
    expect(storedConfig(t).keep).toBe(14);
  });

  it('R2: old names without an id wait until this instance has seven daily backups of its own', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const mine = davInstance(t.db);
    // Seven days of old names, five days of own backups; this run adds today's: six days.
    Array.from({ length: 7 }, (_, i) => dav.files.set(plain(i + 20), Buffer.alloc(10, 1)));
    Array.from({ length: 5 }, (_, i) => dav.files.set(withId(i + 1, mine), Buffer.alloc(10, 1)));
    const oldNames = [...dav.files.keys()].filter((n) => !n.includes(mine));
    await run(t);
    expect(oldNames.every((n) => dav.files.has(n))).toBe(true);
    // Two more own days: seven or more, now the old names are rotated.
    dav.files.set(withId(6, mine), Buffer.alloc(10, 1));
    dav.files.set(withId(7, mine), Buffer.alloc(10, 1));
    await run(t);
    expect(oldNames.some((n) => !dav.files.has(n))).toBe(true);
  });

  it('R3: a file that shows no size is kept, nothing is rotated, and it is reported', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const mine = davInstance(t.db);
    Array.from({ length: 30 }, (_, i) => dav.files.set(withId(i + 1, mine), Buffer.alloc(10, 1)));
    const before = dav.files.size;
    // The server lists the files without a size.
    dav.hooks.listSize = 'none';
    const status = await run(t);
    expect(status.lastError).toBeNull();
    expect(status.rotationUnverified).toBe(true);
    expect(status.rotationError).toBeNull();
    expect(dav.files.size).toBe(before + 1);
    expect(dav.files.has(status.lastFile!)).toBe(true);
    // Next time the size is there again: the flag is gone.
    dav.hooks.listSize = null;
    dav.files.set(withId(31, mine), dav.files.get(status.lastFile!)!);
    dav.files.delete(status.lastFile!);
    expect((await run(t)).rotationUnverified).toBe(false);
  });

  it('Z1: a file the target lists with 0 bytes is removed and reported, the good backup stays', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const mine = davInstance(t.db);
    Array.from({ length: 10 }, (_, i) => dav.files.set(withId(i + 1, mine), Buffer.alloc(10, 1)));
    const before = new Set(dav.files.keys());
    // The upload is answered with 201, but what is stored (and listed) is empty.
    dav.hooks.put = () => ({ store: Buffer.alloc(0), status: 201 });
    const failed = await run(t);
    expect(failed.lastError).toBeTruthy();
    expect(new Set(dav.files.keys())).toEqual(before);
  });

  it('Z1: the night after an empty file takes no day from the good backups', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const mine = davInstance(t.db);
    // One backup per day for 9 days; yesterday also has a 10:00 one of 0 bytes.
    const good = (n: number) => withId(n, mine);
    Array.from({ length: 9 }, (_, i) => dav.files.set(good(i + 1), Buffer.alloc(10, 1)));
    const empty = good(1).replace('T03-00-00Z', 'T10-00-00Z');
    dav.files.set(empty, Buffer.alloc(0));
    const status = await run(t);
    expect(status.lastError).toBeNull();
    // Yesterday's 03:00 backup is still there (the empty one did not take its day), and so is
    // every day the 7-day rule keeps. The empty file is not a backup and left alone.
    expect(dav.files.has(good(1))).toBe(true);
    expect(dav.files.has(good(6))).toBe(true);
    expect(dav.files.has(status.lastFile!)).toBe(true);
  });

  it('N1: the same address written differently does not end the pause', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const mine = davInstance(t.db);
    Array.from({ length: 30 }, (_, i) =>
      dav.files.set(withId(i + 1, mine), Buffer.alloc(200_000, 1)),
    );
    expect((await run(t)).rotationPausedAt).toBeTruthy();
    const url = new URL(dav.url);
    const written = `http://${url.hostname.toUpperCase()}:${url.port}${url.pathname.replace(/\/$/, '')}`;
    const same = await configure(t, webdav(written));
    expect(same.status.rotationPausedAt).toBeTruthy();
  });

  it('N2: the list of backups says which are from this server when several servers are there', async () => {
    const dav = await webdavServer();
    const t = await filled();
    await configure(t, webdav(dav.url));
    const mine = davInstance(t.db);
    await t.request('/api/v1/backup/test', { method: 'POST' });
    dav.files.set(withId(2, mine), Buffer.alloc(10, 1));
    dav.files.set(plain(3), Buffer.alloc(10, 1));
    dav.files.set(withId(4, 'ffffffffffff'), Buffer.alloc(10, 1));
    const { files } = await t.json<{ files: { name: string; thisServer: boolean | null }[] }>(
      t.request('/api/v1/backup/files'),
    );
    const flag = (name: string) => files.find((f) => f.name === name)!.thisServer;
    expect(flag(withId(2, mine))).toBe(true);
    expect(flag(withId(4, 'ffffffffffff'))).toBe(false);
    expect(flag(plain(3))).toBeNull();
  });
});

describe('backupDue', () => {
  const status = (patch: Partial<BackupStatus> = {}): BackupStatus => ({
    lastRunAt: null,
    lastSuccessAt: null,
    lastError: null,
    lastErrorAt: null,
    lastFile: null,
    lastSize: null,
    rotationPausedAt: null,
    rotationPausedFile: null,
    rotationReferenceSize: null,
    rotationError: null,
    rotationUnverified: false,
    ...patch,
  });
  const at = (h: number, m = 0) => new Date(2026, 9, 12, h, m);

  it('runs once a day from the set hour and retries failures hourly', () => {
    const config = { enabled: true, hour: 3 };
    expect(backupDue(config, status(), at(2, 50))).toBe(false);
    expect(backupDue(config, status(), at(3, 5))).toBe(true);
    expect(backupDue({ ...config, enabled: false }, status(), at(4))).toBe(false);
    expect(
      backupDue(
        config,
        status({ lastSuccessAt: at(3, 1).toISOString(), lastRunAt: at(3).toISOString() }),
        at(23),
      ),
    ).toBe(false);
    // Yesterday's backup: due again today.
    expect(
      backupDue(
        config,
        status({
          lastSuccessAt: new Date(2026, 9, 11, 3).toISOString(),
          lastRunAt: new Date(2026, 9, 11, 3).toISOString(),
        }),
        at(3, 5),
      ),
    ).toBe(true);
    // Failed 20 minutes ago: wait; an hour later: retry.
    const failed = status({ lastRunAt: at(3).toISOString(), lastErrorAt: at(3).toISOString() });
    expect(backupDue(config, failed, at(3, 20))).toBe(false);
    expect(backupDue(config, failed, at(4, 5))).toBe(true);
  });
});
