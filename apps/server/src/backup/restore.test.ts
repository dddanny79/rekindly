import type * as FsPromises from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Person } from '@app/shared';
import { people } from '../db/schema';
import { DomainError } from '../lib/errors';
import { createSignedInApp } from '../test/helpers';
import { decryptBackup, encryptBackup } from './crypto';
import { type ExportFile, importAll, isEmpty } from './service';

/** Lets a test act while the restore is writing its photo files. */
const duringWrite = vi.hoisted(() => ({ run: null as null | (() => void) }));
vi.mock('node:fs/promises', async () => {
  const actual = await vi.importActual<typeof FsPromises>('node:fs/promises');
  return {
    ...actual,
    writeFile: (async (...args: Parameters<typeof actual.writeFile>) => {
      duringWrite.run?.();
      return actual.writeFile(...args);
    }) as typeof actual.writeFile,
  };
});

type App = Awaited<ReturnType<typeof createSignedInApp>>;
const apps: App[] = [];
afterEach(() => {
  duringWrite.run = null;
  apps.splice(0).forEach((a) => a.cleanup());
});
const app = async () => {
  const t = await createSignedInApp();
  apps.push(t);
  return t;
};

/** An instance with one person with a photo, and its export. */
async function source() {
  const t = await app();
  const jana = await t.json<Person>(
    t.request('/api/v1/people', {
      method: 'POST',
      json: { spaceId: t.privateSpace, firstName: 'Jana', lastName: 'Berger' },
    }),
    201,
  );
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#4a6' } })
    .png()
    .toBuffer();
  const body = new FormData();
  body.append('file', new Blob([new Uint8Array(png)], { type: 'image/png' }), 'p.png');
  await t.request(`/api/v1/people/${jana.id}/photo`, { method: 'PUT', body });
  const exported = (await (await t.request('/api/v1/export/json')).json()) as ExportFile;
  return { t, jana, exported, photo: exported.data.files[0] as { path: string; data: string } };
}

const filesDir = (t: App) => join(t.dataDir, 'files');

describe('restoring (0.3.10)', () => {
  it('never runs twice at once: the second is refused and the first is not harmed', async () => {
    const { exported, photo } = await source();
    const target = await app();
    const send = () => target.request('/api/v1/import', { method: 'POST', json: exported });
    const [a, b] = await Promise.all([send(), send()]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const refused = a.status === 409 ? a : b;
    expect(await refused.json()).toEqual({ error: 'restore_in_progress' });
    // The restore that ran keeps its photo.
    expect(readdirSync(filesDir(target))).toContain(photo.path);
    expect(isEmpty(target.db)).toBe(false);
  });

  it('is refused when something was created while the photos were being written', async () => {
    const { exported } = await source();
    const target = await app();
    duringWrite.run = () => {
      duringWrite.run = null;
      target.db.insert(people).values({ spaceId: target.privateSpace, firstName: 'Neu' }).run();
    };
    await expect(importAll(target.db, target.dataDir, exported)).rejects.toMatchObject({
      code: 'not_empty',
    });
    // What the user created stays, nothing of the export came in, its photo file is gone.
    const names = target.db
      .select({ name: people.firstName })
      .from(people)
      .all()
      .map((p) => p.name);
    expect(names).toEqual(['Neu']);
    expect(readdirSync(filesDir(target))).toEqual([]);
  });

  it('removes only the files it wrote when it fails, and does not overwrite others', async () => {
    const { exported, photo } = await source();
    const target = await app();
    mkdirSync(filesDir(target), { recursive: true });
    // A file that already sits at that path (e.g. a left-over photo) with other content.
    writeFileSync(join(filesDir(target), photo.path), 'someone else');
    const broken = { ...exported, data: { ...exported.data, organizations: [{ id: 'x' }] } };

    await expect(importAll(target.db, target.dataDir, broken)).rejects.toBeInstanceOf(DomainError);
    expect(readFileSync(join(filesDir(target), photo.path), 'utf8')).toBe('someone else');
    expect(readdirSync(filesDir(target))).toEqual([photo.path]);
  });

  it('puts a photo next to an existing file of the same name instead of over it', async () => {
    const { exported, jana, photo } = await source();
    const target = await app();
    mkdirSync(filesDir(target), { recursive: true });
    writeFileSync(join(filesDir(target), photo.path), 'someone else');

    await importAll(target.db, target.dataDir, exported);
    expect(readFileSync(join(filesDir(target), photo.path), 'utf8')).toBe('someone else');
    const restored = await target.json<Person>(target.request(`/api/v1/people/${jana.id}`));
    expect(restored.photoUrl).toBeTruthy();
    const res = await target.request(restored.photoUrl!);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(Buffer.from(photo.data, 'base64'))).toBe(
      true,
    );
    expect(existsSync(join(filesDir(target), photo.path))).toBe(true);
  });
});

describe('unpacking a backup', () => {
  it('stops at a size limit, whatever the file claims (compressed bombs)', () => {
    const big = JSON.stringify({ filler: 'a'.repeat(5_000_000) });
    const file = encryptBackup(big, 'ein langes Passwort');
    expect(file.length).toBeLessThan(100_000);
    expect(decryptBackup(file, 'ein langes Passwort')).toBe(big);
    expect(() => decryptBackup(file, 'ein langes Passwort', 1_000_000)).toThrow(
      expect.objectContaining({ code: 'backup_too_large' }),
    );
    // A wrong password still says so, before anything is unpacked.
    expect(() => decryptBackup(file, 'falsches Passwort', 1_000_000)).toThrow(
      expect.objectContaining({ code: 'wrong_passphrase' }),
    );
  });
});
