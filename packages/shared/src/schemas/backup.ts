import { z } from 'zod';
import { isoDateTimeSchema } from './common';

export const backupStatusSchema = z.object({
  lastRunAt: isoDateTimeSchema.nullable(),
  lastSuccessAt: isoDateTimeSchema.nullable(),
  lastError: z.string().nullable(),
  lastErrorAt: isoDateTimeSchema.nullable(),
  lastFile: z.string().nullable(),
  lastSize: z.number().int().nullable(),
  /**
   * Set when the last backup was much smaller than the one before: older backups are then
   * kept instead of rotated out until the size is normal again or the user confirms it.
   */
  rotationPausedAt: isoDateTimeSchema.nullable().default(null),
  rotationPausedFile: z.string().nullable().default(null),
  /** Size of the backup the smaller ones are compared with (bytes). */
  rotationReferenceSize: z.number().int().nullable().default(null),
  /** The last backup went through, but old ones could not be deleted (e.g. append-only target). */
  rotationError: z.string().nullable().default(null),
  /** The new backup is at the target but its size could not be checked: nothing was cleaned up. */
  rotationUnverified: z.boolean().default(false),
});
export type BackupStatus = z.infer<typeof backupStatusSchema>;

export const BACKUP_KINDS = ['webdav', 's3'] as const;

/** Backup configuration as shown in the settings (secrets are never returned). */
export const backupSettingsSchema = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  kind: z.enum(BACKUP_KINDS),
  /** Local hour (server time zone) from which the nightly backup runs. */
  hour: z.number().int(),
  webdav: z.object({ url: z.string(), username: z.string(), hasPassword: z.boolean() }).nullable(),
  s3: z
    .object({
      endpoint: z.string(),
      region: z.string(),
      bucket: z.string(),
      prefix: z.string(),
      accessKeyId: z.string(),
      hasSecret: z.boolean(),
    })
    .nullable(),
  hasPassphrase: z.boolean(),
  /**
   * A “keep N” (N above the old default of 14) from before 7/4/6 is still honoured until
   * the settings are saved again.
   */
  legacyKeep: z.number().int().nullable().default(null),
  status: backupStatusSchema,
});
export type BackupSettings = z.infer<typeof backupSettingsSchema>;

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), { message: 'http_url' });

/** Empty secrets keep the stored value. */
export const backupConfigInputSchema = z.object({
  enabled: z.boolean(),
  kind: z.enum(BACKUP_KINDS),
  hour: z.number().int().min(0).max(23),
  /**
   * @deprecated Ignored since 0.3.10 (7 daily, 4 weekly and 6 monthly backups are kept);
   * still accepted so that older clients keep working.
   */
  keep: z.number().int().min(1).max(365).optional(),
  passphrase: z.string().min(8).max(200).optional(),
  webdav: z
    .object({
      url: httpUrl,
      username: z.string().trim().max(200),
      password: z.string().max(500).optional(),
    })
    .optional(),
  s3: z
    .object({
      endpoint: httpUrl,
      region: z.string().trim().min(1).max(50),
      bucket: z.string().trim().min(1).max(100),
      prefix: z.string().trim().max(200).optional(),
      accessKeyId: z.string().trim().min(1).max(200),
      secretAccessKey: z.string().max(500).optional(),
    })
    .optional(),
});
export type BackupConfigInput = z.infer<typeof backupConfigInputSchema>;

export const backupFileSchema = z.object({
  name: z.string(),
  /** `null` if the target does not report one. */
  size: z.number().int().nullable(),
  modified: isoDateTimeSchema.nullable(),
  /** Only set when backups of several servers are in the folder: made by this server? */
  thisServer: z.boolean().nullable().default(null),
});
export type BackupFile = z.infer<typeof backupFileSchema>;

export const backupFileListResponseSchema = z.object({ files: z.array(backupFileSchema) });

export const restoreBackupRequestSchema = z.object({
  name: z.string().min(1).max(200),
  passphrase: z.string().min(1).max(200),
});

/** Today page: a failed or long overdue automatic backup. */
export const backupWarningSchema = z
  .object({ state: z.enum(['failed', 'stale', 'paused']), at: isoDateTimeSchema })
  .nullable();
