# Changelog

All notable changes are documented here. The project follows
[Semantic Versioning](https://semver.org/); while at 0.x, minor versions may contain
breaking changes (always with a migration path for your data).

## [Unreleased]

## [0.3.7] — 2026-12-17

### Changed

- **Backups remember longer** — **please read: this changes which backups are deleted.**
  The newest backup of each of the last 7 days, 4 weeks and 6 months is kept (before: the
  newest 14, or the number you chose). If you had chosen more than 14, that number still
  applies until you save the backup settings again; save only if you accept the new rule.
  A backup is checked at the target before anything is deleted; after one that is much
  smaller than the last good one nothing is deleted and Today says so (one button
  confirms). New backup files carry the instance's id, so instances sharing a folder do
  not delete each other's backups; only the app's own files are ever deleted. An empty
  instance makes no scheduled backup. The “Keep backups” setting is gone. Old file names
  without an id are only deleted once this instance has seven days of its own backups and
  no other instance's files are in the folder. A copied `/data` folder has the same id:
  give it its own backup folder. Instances that share a backup folder should be
  updated within the same week.
- **“Met” as a month in words:** “May 2023” (“Mai 2023”) instead of “05/2023”, in the
  details and in the people list column. Periods (jobs, organization members) use the
  short month: “Sep 2023 – Dec 2, 2024”.

### Fixed

- **Deleted for good means deleted:** a person purged from the trash leaves no card
  text and none of the extra vCard lines a phone sent in the sync data any more.
  A content-free marker stays, so a phone that was offline still learns that the card
  is gone. The daily clean-up also empties what earlier versions left behind.
- **Purging also removes what an import filled in on that person** (nickname, birthday,
  note …), and the daily clean-up removes photo files that no person uses (also those earlier
  merges and purges left behind), for good. Deleted
  text is overwritten in the database file instead of staying in free pages. Remnants
  of what was deleted with earlier versions can remain in the file until that space is reused.
- **Emptying the trash works after a space with an import history was in it.** Before,
  it failed with an error every time, and the photos of purged people stayed on disk.
  Files of purged items are now removed even if a later item fails.
- **Restoring a backup from another instance works after a contact import.** Before,
  it said the file was invalid.
- **An update that left broken references stays refused.** Before, only the first start
  stopped with the message; a restart then ran on the broken data.
- **The AI sees only notes of released spaces.** A note reaches the AI provider or MCP
  only if its own space and the spaces of all the people linked to it are “AI allowed”.
  Nothing of any other note is sent (briefing, last contact, search hits and excerpts,
  summary, answers, fact suggestions), its words do not decide which people are found,
  and follow-ups made from it are left out. Calendar feeds of some spaces keep the follow-ups
  of the people they cover; one made from a note of another space shows only “Follow-up –
  name”.
- **The saved AI key stays with its server.** Changing the provider or the server address
  now needs a new key; before, the old key was sent to the new address. The settings page
  says so. Switching AI off keeps the key for when you switch it on again for the same
  server.
- **Calendar feeds of some spaces no longer name people of other spaces** in “via …”.
- **Restoring is safer:** never two at once; the instance must still be empty when the data
  is written; a failed restore removes only the photos it wrote itself and never touches
  existing files; a backup may not unpack to more than 512 MiB.
- **Long e-mail and web addresses wrap at `@`, `.` and `/`** on the phone instead of
  in the middle of a word.
- **A failed refresh no longer turns a person or organization page into “Page not
  found”** (laptop woke up offline, server restarting); only a real 404 does. If a page
  cannot be loaded at all, it says why and has a “Try again” button.
- **Inline editing shows the real reason** when a save fails (offline, session expired,
  too many requests). Rejected input still says “Something went wrong” for now.
- **The name filter of the people list finds what you see:** “jana berger”, “berger
  jana” and “Berger, Jana” all find Jana Berger, also with a nickname in brackets or a
  suffix (“Jana (Jani) Berger”, “(Jani)”).
- Editing an organization link with a full date in English no longer reports the date
  as invalid.

### Under the hood

- Patch updates of hono, @hono/node-server, nodemailer and fast-xml-parser (security
  advisories).
- `MIGRATIONS_DIR` is documented; the backup step in the Coolify guide points to the
  built-in backups.

### Upgrading from 0.3.6

No database migration. The first start takes a moment longer once, because the search
index is cleaned. Please read the note on backups above: which old backups are deleted
changes. If you use AI or MCP: notes from a space that is not “AI allowed”, or linked to
a person in one, no longer reach it. Photo files nobody uses any more are removed for good
by the daily clean-up.

## [0.3.6] — 2026-12-13

### Added

- **Undo after a delete:** whatever you delete in the app (a person, an
  organization, a timeline entry, a fact, a question, a day, contact details, an
  address, a link to an organization or a relationship, a space, tag, field or
  relationship type, a theme, a photo) shows “Moved to the trash · Undo” at the
  bottom for a few seconds. `⌘Z` / `Ctrl+Z` does the same outside of text fields. A
  person or organization brought back this way opens again.
- **The people list remembers how you left it:** sort order and filters (tag,
  organization, favourites, indirect, archive) are kept per device, like the columns.
  The name search lasts only for the tab. When the remembered filters match nobody,
  “Show everyone” clears them.
- **Tab titles:** the browser tab names the page (“Jana Berger · Rekindly”, “Today ·
  Rekindly”, “Settings · Rekindly”), which helps with several tabs, the history and
  bookmarks.

### Changed

- **Photos go to the trash:** a photo replaced or removed in the app, replaced by a
  phone through CardDAV or added by an import you undo goes to the trash with its
  person, with a preview. Restoring it makes it the person's photo again; the photo
  they have then goes to the trash in its place.

### Fixed

- **Merging duplicates no longer loses a photo:** when the kept person took over the
  other person's photo, purging the other person from the trash later deleted that
  photo. Now the photo stays with the kept person, and their earlier photo goes to the
  trash instead of staying behind unused.
- Purging the trash removes a photo file only if no person uses it any more.

### Upgrading from 0.3.5

One database migration runs automatically (photos can be in the trash); the copy
from before the update is kept in `/data/backups`. Nothing else to do.

## [0.3.5] — 2026-11-23

### Fixed

- **Each device sees only its own spaces, also when syncing changes:** a device
  connected to some spaces no longer hears about cards of other spaces. Before,
  changed or deleted cards of all spaces were reported to it as removed, with
  their resource names. Now a removed card is reported only to devices that could
  see it.
- **A new contact from a device never replaces a contact of another space:** a
  new card under a name that belongs to a contact in a space the device does not
  see is refused (`409`) instead of taking over that name.
- **No missed changes after a contact was created on a device:** reusing the name
  of a deleted card could make the newest change number go back, so a device could
  miss changes.
- **Two changes at the same time:** changes from devices are applied one after the
  other. Of two changes to the same version of a contact, the second has to fetch
  the contact first instead of silently undoing the first (this could happen when a
  photo was part of the change).

### Security

- **Failed sign-ins on CardDAV:** after 20 failed attempts within 15 minutes from
  one address, that address waits, even with the right password. Before, the right
  password still got in, so guessing was hardly slowed down.
- The log no longer contains the user name of a rejected CardDAV sign-in.

### Changed

- **Sync tokens belong to one instance:** after a restore onto a new server,
  devices notice that their sync state is from somewhere else and sync everything
  once.

### Upgrading from 0.3.4

One database migration runs automatically (the spaces each synced card has been
in); the copy from before the update is kept in `/data/backups`. After the update
every connected device syncs its address book once completely. This happens on its
own and creates no duplicates.

## [0.3.4] — 2026-11-14

### Added

- **Names the way you read them:** Settings › General › Names lets you show names
  as “First Last” or “Last, First” and sort by last or first name, like on the
  iPhone. It applies wherever Rekindly writes a name: lists, person page, Today,
  search, relationships, organization members, the daily mail, the calendar
  subscription and the AI/MCP context. A nickname stays with the first name
  (“Berger, Jana (Jani)”). The default stays as before; CardDAV and vCard `FN` are
  unchanged, the phone has its own setting for this.
- **Choose the columns of the people list:** the new “Columns” button picks which
  columns the list shows and in which order (drag, or keyboard and up/down
  buttons), with a reset. Besides role · organization, tags and last contact you
  can add birthday, email, phone, city, nickname, pronouns, “who is this”, how you
  met, keep-in-touch rhythm, space, added, last changed and your custom fields. The
  choice is saved per device. On the phone, the line under the name shows the first
  two chosen columns.
- **API:** `GET /api/v1/people` returns extra values only when asked for with
  `include=` (for example `include=birthday,email,city`).

### Changed

- Pickers and @-mentions match word by word, so “jana berger” also finds
  “Berger, Jana”.
- Organization members follow the sort order setting.
- “Last changed” is its own column; the “last contact” column no longer switches
  to it when sorting by last change.

### Upgrading from 0.3.3

No database migration. Nothing to do.

## [0.3.3] — 2026-11-06

### Changed

- **Sync keeps the old value:** when a phone or another address book changes a
  person's name, nickname, birthday, “who is this” or role, the timeline entry now
  shows the old value next to the new one (“Birthday changed: March 12, 1980 → —”).
  If a change from a device was not what you wanted, you can put the old value back
  by hand.

### Added

- **Notice on Today for contacts deleted on a device:** deleting a contact on the
  phone still moves the person to the trash for 30 days. Today now says so, with the
  number of people and the date until they stay in the trash, a link to the trash and
  a button to dismiss the notice. It comes back with the next deletion from a device.

### Fixed

- **A birthday the app cannot read no longer removes the stored one:** some address
  books send a birthday as free text (`BDAY;VALUE=text`). Rekindly keeps the birthday
  it has, notes the text in the timeline, and the device gets the kept birthday back.

### Upgrading from 0.3.2

One database migration runs automatically (a column that marks people deleted by
sync); the copy from before the update is kept in `/data/backups`. Contacts deleted
on a device before the update are in the trash as before, but not counted in the
notice.

## [0.3.2] — 2026-10-26

### Changed

- **No more zoom on the iPhone:** on touch screens, form fields use at least 16px text,
  so Safari no longer zooms in when you tap a field and no longer stays zoomed in after
  a dialog closes. Zooming with two fingers works as before.
- **Websites are links:** an organization's website and custom fields of type URL open
  in a new tab when tapped. Editing them now has its own pencil button, like contact
  details.

### Added

- **Map and directions for addresses:** every address of a person or organization has
  “Map” and “Directions” links. They open Apple Maps on iPhone, iPad and Mac and
  OpenStreetMap on other computers. On Android, “Map” opens your maps app and
  “Directions” opens Google Maps. These are only links: Rekindly looks nothing up, and
  an address goes to a maps service only when you tap one of them.

### Fixed

- **Blank app after an update:** the start page was sent without a cache rule, so
  browsers and iPhone home screen apps could keep the old one for hours. After an
  update it pointed to files that no longer exist, and the app stayed empty (black in
  dark mode). Browsers now check the start page on every load. The files it loads have
  their content in their name and are kept for a year. A file that does not exist is
  now a plain “not found” instead of the start page: while an update rolled out, a
  CDN like Cloudflare could store the start page in place of a script, and the app
  stayed blank until its cache was cleared. (Re-released as 0.3.2 on the same day.)

### Upgrading from 0.3.1

Nothing to do: 0.3.2 has no database migrations.

If the app stays blank once after the update, reload it without the cache
(`Ctrl+Shift+R`), or on the iPhone swipe the home screen app away and open it again.

## [0.3.1] — 2026-10-16

### Changed

- **Safe updates:** before an update changes the database, the app saves a copy of it
  to `/data/backups/pre-update-….sqlite` (the newest 3 are kept). Without a copy, it
  does not update. The update itself runs with foreign keys switched off, so rebuilding
  a table can never take dependent rows (entries, facts, links, …) with it; afterwards
  every reference is checked, and the app stops with a clear message instead of running
  on a damaged database. See [deployment](docs/deployment.md#updating).

### Upgrading from 0.3.0

Nothing to do: 0.3.1 has no database migrations. From the next update that changes
the database on, the copy is saved first.

## [0.3.0] — 2026-10-14

### Added

- **Ask next time:** collect questions for the next conversation with someone (“How
  was the marathon?”). They sit at the top of the briefing, can be added there or with
  `/ask …` (also `/frag …`) in the timeline input, reordered, edited and deleted (to
  the trash). Tick one once you have asked; with an answer, a note with question and
  answer is added to the timeline. Open questions are searchable and part of the MCP
  briefing, exports and backups.
- **Recurring days:** besides the birthday, a person can have wedding
  anniversaries, anniversaries, memorial days, name days, the day you met or own
  days (with or without year), under _Details_. Days in the next 14 days show in the
  briefing and on Today together with birthdays, in the daily mail and, if chosen, in
  the calendar subscription. Tactful texts: memorial days count the years since,
  never what someone “turns”. Two-way CardDAV sync with the iPhone (anniversary and
  labelled date fields), vCard and Monica import, trash, export, MCP.
- **Remind per day:** each recurring day has a _Remind_ switch (bell in the details).
  Switched off, the day stays in the details and the briefing but leaves Today, the
  daily mail and calendar subscriptions — e.g. for a memorial day you want to know,
  not be reminded of.
- **Calendar subscriptions can be changed** (name, spaces, birthdays, other days)
  without a new link.

### Changed

- Calendar subscriptions: birthdays are _None_, _Only indirect contacts_ or _All_.
  With CardDAV the iPhone already shows its contacts' birthdays; _Only indirect
  contacts_ adds the rest without showing any birthday twice. Existing subscriptions
  keep what they had (all or none). API: `birthdays` replaces `includeBirthdays`, which
  is still accepted and returned.
- Export format version 3 (adds `questions` and `personDates`); files of version 1 and
  2 still import.
- Dates that earlier versions kept from the iPhone as unknown vCard fields become
  recurring days on start.

### Upgrading from 0.2

Three database migrations run automatically on start. Make a backup first
(`docker exec <container> node dist/cli.js backup`). 0.2 cannot import exports or
backups made by 0.3 (format version 3); 0.3 imports all older files.

## [0.2.0] — 2026-10-13

### Added

- **Mail:** SMTP settings in the app (or `SMTP_*` environment variables), a daily
  summary of due follow-ups, birthdays and overdue contacts, and sign-in codes by
  email (two-factor) with trusted browsers and the `disable-2fa` command. Failed
  mails explain the likely cause; `docs/mail.md` has a troubleshooting section.
- **Themes and layouts:** six built-in themes for light and dark mode (Rekindly,
  Ledger, Hearth, Clear, Studio, Forest), five layouts for the person page
  (Classic, Conversation, Profile, Address book, Focus), own themes built in the app
  with a live preview and shared as a file (`docs/themes.md`). Chosen per device,
  with a default for the instance.
- **Logo**, favicons and home screen icons.

### Changed

- Calendar subscriptions: birthdays are _None_, _Only indirect contacts_ or _All_.
  With CardDAV the iPhone already shows its contacts' birthdays; _Only indirect
  contacts_ adds the rest without showing any birthday twice. Existing subscriptions
  keep what they had (all or none). API: `birthdays` replaces `includeBirthdays`, which
  is still accepted and returned.

- Export format version 2: full exports and backups now include own themes. Files
  of version 1 still import; 0.1 cannot import files of version 2.
- Settings that belong to the instance (backup target, the sign-in-code switch, mail
  delivery state) are no longer part of exports, so a restore on another server
  cannot lock you out.

### Fixed

- Backups with a photo whose file was missing on disk could not be restored.
- Phones: the label picker for phone numbers and emails works on the iPhone; the
  filter buttons of the people list and the export button no longer run off screen.

### Upgrading from 0.1

Two database migrations run automatically on start. Make a backup first
(`docker exec <container> node dist/cli.js backup`). Mail is optional; see
`docs/mail.md` for the settings and the `SMTP_*` variables.

## [0.1.0] — 2026-10-13

First public release:

- People and organizations, briefing, timeline, facts, follow-ups, relationships,
  indirect contacts, tags, custom fields, spaces
- Today page, full-text search with umlaut folding, command palette, trash (30 days)
- Account with password and passkeys; English and German; light and dark mode
- CardDAV sync (iPhone and others), calendar subscription (ICS)
- Import from vCard, CSV (Google, Outlook) and Monica (export or API) with preview,
  duplicate detection and undo; finding and merging duplicates
- Full export and restore, vCard export, encrypted automatic backups (WebDAV, S3)
- Optional AI (OpenAI-compatible incl. LM Studio/Ollama, or Anthropic): briefing
  summary, fact suggestions, questions with sources — per space opt-in
- API tokens, OpenAPI reference at `/api/docs`, MCP server for Claude
- One Docker image (amd64, arm64), SQLite, no telemetry

[Unreleased]: https://github.com/dddanny79/rekindly/compare/v0.3.7...HEAD
[0.3.7]: https://github.com/dddanny79/rekindly/compare/v0.3.6...v0.3.7
[0.3.6]: https://github.com/dddanny79/rekindly/compare/v0.3.5...v0.3.6
[0.3.5]: https://github.com/dddanny79/rekindly/compare/v0.3.4...v0.3.5
[0.3.4]: https://github.com/dddanny79/rekindly/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/dddanny79/rekindly/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/dddanny79/rekindly/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/dddanny79/rekindly/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/dddanny79/rekindly/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/dddanny79/rekindly/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/dddanny79/rekindly/releases/tag/v0.1.0
