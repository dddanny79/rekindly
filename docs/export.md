# Export, import and backup

## In the app

**Settings → Data**

- **Download full export (JSON):** everything in one file — the basis for backups.
- **Contacts as vCard:** all contacts or one space, for other address books
  (indirect contacts are left out).
- **Restore:** imports a full export into an instance that has no people,
  organizations or entries yet (e.g. right after the setup).

API: `GET /api/v1/export/json`, `GET /api/v1/export/vcf?spaceId=…`,
`GET /api/v1/import/status`, `POST /api/v1/import` (body: the export file).

## Format (version 3)

```json
{
  "format": "rekindly-export",
  "version": 3,
  "exportedAt": "2026-10-12T14:00:00.000Z",
  "app": { "name": "Rekindly", "version": "0.0.0" },
  "data": {
    "spaces": [],
    "relationshipTypes": [],
    "tags": [],
    "fieldDefinitions": [],
    "organizations": [],
    "people": [],
    "contactPoints": [],
    "addresses": [],
    "affiliations": [],
    "facts": [],
    "entries": [],
    "entryPeople": [],
    "reminders": [],
    "relationships": [],
    "personTags": [],
    "fieldValues": [],
    "settings": [],
    "davExtras": [],
    "themes": [],
    "questions": [],
    "personDates": [],
    "files": [
      {
        "id": "…",
        "path": "….jpg",
        "mime": "image/jpeg",
        "size": 0,
        "sha256": "…",
        "createdAt": "…",
        "data": "<base64>"
      }
    ]
  }
}
```

- Every list holds the rows of one table as the database stores them, with the
  original ids and timestamps, field names in camelCase (see
  `apps/server/src/db/schema`). Dates are ISO strings in UTC, birthdays `YYYY-MM-DD`
  or `--MM-DD`.
- **The trash is included** (rows with `deletedAt`), so a restore brings it back.
  This includes replaced or removed photos (`files` with `deletedAt` and the
  `personId` they belonged to).
- `entryPeople` keeps the order in which people were linked to an entry.
- `davExtras`: vCard fields from address book clients that the app has no field for.
- `themes`: themes made or imported on this instance (the built-in ones are part of the app).
- `questions`: questions for next time, open ones and asked ones (`askedAt`).
- `personDates`: recurring days besides the birthday (`kind`, own `label` for custom
  days, `date` as `YYYY-MM-DD` or `--MM-DD`, `remind`: shown on Today, in the daily
  mail and calendar subscriptions; missing in older files = on).
- **Not included:** the account (name, email, password), passkeys, sessions, app
  passwords, API tokens and calendar links (credentials stay with the instance), the
  settings that belong to the instance (backup target, the sign-in-code switch, mail
  delivery state, the CardDAV instance id), and data the app derives itself (search index, CardDAV cache,
  recently viewed). The stored SMTP password and AI key are included only sealed with
  the instance's key; on another server, enter them again.
- Version 3 added `questions` and `personDates`, version 2 `themes`; older files
  import as before.
- `version` grows with incompatible changes; an import refuses files from a newer
  version than it knows.

## Restore

1. Start a new, empty instance (new volume) and run the setup.
2. Settings → Data → Restore → choose the export file → Import.
3. Reconnect devices (Settings → Sync, API & MCP): new app passwords, calendar links and API tokens.

The import checks every photo against its checksum and all references; on any
problem nothing is imported. Only one restore runs at a time (a second one is refused
with `restore_in_progress`), and it only works while the instance is still empty — also
at the moment the data is written, not just when it starts. If it fails, only the photo
files it wrote itself are removed. A photo whose file name is already taken in `files/`
is stored under another name; existing files are never overwritten or deleted. A backup
file may unpack to at most 512 MiB (`backup_too_large`).

## Automatic backups

**Settings → Data → Automatic backup**

Every night (time configurable) the app makes a full export, compresses and
encrypts it and uploads it to

- a **WebDAV** folder (Nextcloud, ownCloud, Synology, Hetzner Storage Box …), or
- **S3-compatible** storage (Hetzner Object Storage, Backblaze B2, AWS S3, MinIO …;
  path-style requests, Signature Version 4).

After each backup the app checks that the new file is at the target with the size it
sent, and only then thins out old ones: the newest backup of each of the last
**7 days, 4 weeks and 6 months** is kept, the rest is deleted (the same for WebDAV and
S3). In doubt nothing is deleted:

- Only files that are clearly this instance's backups are ever deleted:
  `rekindly-<date>-<instance id>.backup` with its own id, and older names without an id
  (also the ones from before the rename) — the latter only while no other instance's files
  are in the folder and this instance already has seven days of backups with its own id. Everything else stays.
- **Several instances may share a folder**; each only rotates its own files. Backups of an
  instance that no longer exists (for example after moving to a new server) stay until you
  remove them by hand. A copied `/data` folder (a second instance started from a copy) has
  the same id: give it its own backup folder, or both will rotate each other's files.
- An instance without any data makes no scheduled backup and never rotates, so a fresh
  server cannot push out the backups you are about to restore.
- **If a backup is much smaller than the last good one** (less than 75 % of its size;
  sizes under 20 KB are not compared), nothing is deleted this time: a sudden drop can mean
  that data went missing. Today and the settings page show a notice with the button **The
  smaller size is right**; until it is pressed, or a backup of normal size follows, older
  backups stay.
- A file the target lists with 0 bytes is not a backup: if it is the one just uploaded it
  is removed and the run fails; older empty files take no day, week or month and are left
  alone. If the target reports no sizes at all, nothing is cleaned up and the settings page
  says so.
- If the target refuses to delete (e.g. append-only storage), the backup still counts as
  successful; the settings page shows the problem separately.
- If you had set “keep N backups” above 14 in an earlier version, the newest N stay (next to
  the rule above) until you save the backup settings again. For new settings `keep` is
  ignored (deprecated); the API still accepts it. The server always stores `keep: 14`, so
  an older version after a downgrade does not delete everything.
- A backup that would unpack to more than 512 MiB is not made (it could not be restored);
  the run fails with a message.

**Back up now**
runs one immediately, **Test connection** writes and deletes a small test file. A
failed backup, or none for more than three days, shows a warning on the Today page.
If a run fails, the app tries again every hour until it succeeds that day.

Files are named `rekindly-2026-10-12T03-00-05Z-<instance id>.backup` (older backups without the id, and from before the rename, are still listed and restored). The instance id is the one used in CardDAV sync tokens; a restore onto a new server gets that server's own id.

### Encryption

Backups are encrypted on the server with the **backup password** before they are
uploaded: AES-256-GCM, key from the password via scrypt (N = 2¹⁵, r = 8, p = 1).
File layout: `PGBACKUP1\n`, salt (16 bytes), IV (12), auth tag (16), then the
encrypted gzip of the export JSON. **Without the backup password a backup cannot be
restored** — store it separately, e.g. in a password manager.

The target credentials and the backup password are stored encrypted in the database
with the instance key (`APP_SECRET`, or else `DATA_DIR/secret.key`). They are never
part of an export or a backup. After moving to a new server without the same key,
enter them again.

### Restore from a backup

1. Start a new, empty instance and run the setup.
2. Settings → Data → Automatic backup: set up the same target (and a backup password).
3. **Show backups at the target** → **Restore** → enter the backup password of that
   backup.

Or download a `.backup` file from the target and choose it under **Restore**; the
app then asks for its backup password.

API: `GET`/`PUT /api/v1/backup`, `POST /api/v1/backup/test`, `POST /api/v1/backup/run`,
`POST /api/v1/backup/rotation/resume`, `GET /api/v1/backup/files`,
`POST /api/v1/backup/restore`; `POST /api/v1/import`
also accepts a backup file (`Content-Type: application/octet-stream`, password in the
header `X-Backup-Passphrase`, URL-encoded).

## Database snapshots

Additionally the server can write SQLite snapshots into the volume (see
[deployment](deployment.md#backup-and-restore)).
