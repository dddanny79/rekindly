import { createHash } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { and, eq, isNull } from 'drizzle-orm';
import sharp from 'sharp';
import type { Db } from '../db/client';
import { files, people } from '../db/schema';
import { DomainError } from '../lib/errors';
import { nowIso } from '../lib/sql';

export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const PHOTO_SIZE = 512;

export const fileUrl = (id: string | null) => (id ? `/api/v1/files/${id}` : null);

/**
 * Normalizes an uploaded photo: applies the EXIF orientation, scales it to fit
 * 512×512, re-encodes it as JPEG without metadata (EXIF/GPS are dropped).
 */
export async function storePhoto(db: Db, dataDir: string, input: Buffer) {
  let output: Buffer;
  try {
    output = await sharp(input, { failOn: 'error' })
      .rotate()
      .resize(PHOTO_SIZE, PHOTO_SIZE, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 85, mozjpeg: true })
      .toBuffer();
  } catch {
    throw new DomainError(400, 'invalid_image');
  }
  const id = crypto.randomUUID();
  const path = `${id}.jpg`;
  await writeFile(join(dataDir, 'files', path), output);
  return db
    .insert(files)
    .values({
      id,
      path,
      mime: 'image/jpeg',
      size: output.length,
      sha256: createHash('sha256').update(output).digest('hex'),
    })
    .returning()
    .get();
}

/**
 * Removes a file that was just stored and is not used (an import or a sync that
 * failed). Photos people had go to the trash instead: `trashPhoto`.
 */
export async function removeFile(db: Db, dataDir: string, id: string) {
  const row = db.select().from(files).where(eq(files.id, id)).get();
  if (!row) return;
  db.delete(files).where(eq(files.id, id)).run();
  await rm(join(dataDir, 'files', row.path), { force: true });
}

/**
 * A person's photo was replaced or removed: it goes to the trash with that person
 * and can be put back for 30 days. Call it after the person no longer points to it.
 */
export function trashPhoto(db: Db, id: string, personId: string, now = nowIso()) {
  db.update(files)
    .set({ deletedAt: now, personId })
    .where(and(eq(files.id, id), isNull(files.deletedAt)))
    .run();
}

/**
 * Deletes a photo for good, but only if no person (also none in the trash) still
 * uses it. A trashed photo that is still in use simply leaves the trash.
 */
export async function purgeFile(db: Db, dataDir: string, id: string) {
  const used = db.select({ id: people.id }).from(people).where(eq(people.photoFileId, id)).get();
  if (used) {
    db.update(files).set({ deletedAt: null }).where(eq(files.id, id)).run();
    return;
  }
  await removeFile(db, dataDir, id);
}

export async function readStoredFile(db: Db, dataDir: string, id: string) {
  const row = db.select().from(files).where(eq(files.id, id)).get();
  if (!row) return null;
  try {
    return { row, data: await readFile(join(dataDir, 'files', row.path)) };
  } catch {
    return null;
  }
}
