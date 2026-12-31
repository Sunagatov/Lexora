# Confirmed API Surface

This is a concise route summary based on inspected routers. Inspect router and schema files before changing request/response contracts.

## Auth And Protection

- Public: `GET /health`, `GET /health/ready`, `GET /api/config/public`, `POST /auth/login`.
- `/health` is process liveness. `/health/ready` checks the vocabulary table with
  a separate read-only connection, a three-second connection timeout and a
  two-second statement timeout. Unavailable storage/schema returns HTTP 503 with
  a fixed status and no database details. Database failures after session
  verification use a generic database error instead of blaming sign-in.
  Diagnostics include the exception type and a validated SQLSTATE when present.
  Never log driver messages, SQL or parameters for these failures.
- `GET /auth/session` validates the registered session and returns its CSRF token.
- `POST /auth/logout` revokes the current cookie, then clears it. An existing
  cookie requires CSRF or a trusted browser Origin (also used by deferred logout).
- `POST /auth/logout-all` requires session + CSRF and revokes every registered
  session, including the caller. My Lexora → Security exposes this action.
- API-key protected: `POST /api/words/bulk` uses `X-Api-Key`.
- Session + CSRF protected: routers mounted in `backend/app/main.py` with `verify_session` and `verify_csrf`.

Offline writes waiting for device storage reject with HTTP-style 409 if the
learning or translation language changes before application. No replica change
is queued in that case; retry in the original language. Server offline conflict
checks compare current locked rows, including when a session already cached the
same entity. Online partial word edits preserve unrelated committed explanation
fields and record progress from the current level.

Session cookies contain random opaque tokens; only credential-bound token hashes,
credential fingerprints and expirations are stored in `lexora_auth_sessions`. Password/
signing-secret changes invalidate earlier sessions; startup and new login purge
older credential rows so reusing an earlier password cannot revive them. Restart
all backend workers when changing credential configuration. Legacy JWTs are rejected, requiring one fresh sign-in
after migration `20261107_0017`. Database failures fail closed. Durable atomic
login budgets return `429` with `Retry-After`; stale counters/sessions are cleaned
up during login. Vocabulary, progress and API-key imports keep their contracts.

Protected router groups:

- `/api/topics`
- `/api/words`
- `/api/smart-review`
- `/api/trash`
- `/api/stats`
- `/api/ai-curation`
- `/api/offline`
- `/api/preferences`

## Owner Preferences And Favorites

- `GET /api/preferences` returns validated defaults plus saved global settings;
  `PATCH /api/preferences` merges only submitted fields. Both require the normal
  session and CSRF checks. Settings are for the existing single owner, not accounts
  for multiple people. Unknown fields, invalid values and explicit nulls are rejected.
- Page size (50/100/200), sorting, language choices, theme, card/gesture/display
  toggles and per-language pronunciation modes persist in `app_preferences`.
  Partial updates serialize on its singleton row to preserve unrelated edits.
- Shared `word_mix` preferences contain `size` (whole number 1–1000), nonempty
  `levels` (1/3/4/5), `cefr_levels` (empty means all), `cooldown_days` (0–365) and
  `balance_topics`. Nested patches merge submitted fields. Reads expose the
  existing server defaults until customised; unrelated settings saves do not
  change the generation algorithm. No schema migration is needed for this JSON key.
  Customised mixes select unique active words inside the current learning language,
  apply knowledge/CEFR/cooldown filters and optionally distribute choices across
  topics. Topic selection always includes all topics. Settings apply on the next
  generation, preserving the existing set, its IDs and completion state.
- Word responses include `is_favorite`; existing word PUT accepts that flag alone
  without changing knowledge or topics. `favorites_only=true` filters word lists,
  ordered IDs and knowledge summaries inside the selected learning library.
- Excel export accepts repeated `languages`, `favorites_only` and `topic_ids`.
  One language returns a flat XLSX; multiple return a ZIP of independently
  importable language-specific XLSX files. Hidden language metadata is preserved.
  These are vocabulary exports, not backups of owner settings or favorite flags.
- Migration `20261031_0016` adds favorites and preferences. Downgrade refuses to
  discard saved settings or favorites.

## Language Context

- `X-Lexora-Language` selects the learning library (`en` by default). Accepted:
  `en`, `zh`, `es`, `de`, `tr`, `tt`, `ar`, `fr`, `pt`; legacy `ru` remains valid.
- `X-Lexora-Translation-Language` selects workbook/search content (`ru` by default,
  optional `en`). Unsupported header values return `400`.
- Word/topic lists, IDs, hierarchy, Trash, statistics, usage events and Daily Mix
  are scoped to the learning language. Word IDs remain globally stable. A word
  cannot move between learning languages through an update.
- Create/update translation payloads use `translation_language: "ru" | "en"`.
  Only that translation group and its definition/notes change. `WordResponse`
  includes `translation_groups`, `explanation_groups` and optional `transliteration`;
  legacy `translation_entries`, `definition`, `notes` retain Russian/default content.
- Word responses and offline snapshots also include nullable `pronunciation_easy`
  and `pronunciation_note_ru`. These import-only hints are separate from IPA,
  audio and transliteration. Normal edits preserve them; a term change clears
  stale hints. See `easy-pronunciation.md` for the reviewed Spanish import.
- Offline snapshots include all learning libraries when `X-Lexora-All-Languages: true` is sent; legacy clients receive their selected library only. Each queued edit syncs with
  its own library header, independent of the currently selected UI language.
- Workbook exports bind their language context in a hidden metadata sheet.
  Preview hashes and recovery records include both languages; apply rejects
  a preview from a different context. Legacy workbooks without metadata use
  the explicitly selected context.
- Legacy AI-review/curation formats use Russian translations. For English content,
  use workbook preview/apply or normal word editing. See `multilingual.md`.

## Offline Copy And Synchronization

- `GET /api/offline/snapshot` returns version 1 of the complete word/topic copy,
  including Trash, all topic relationships and public retention settings.
- `GET /api/offline/snapshot?include_revisions=true` also returns a versioned inventory of
  server-issued word and topic digests. `POST /api/offline/delta` accepts this inventory
  and returns changed rows with their new digests plus IDs permanently removed from the library.
  An empty digest requests the canonical row after an acknowledged local edit. The client
  merges the response after its outbox drains and falls back to a full snapshot when needed.
- `include_cursor=true` requests an all-language PostgreSQL catalog cursor from the snapshot or
  legacy delta endpoint. Once saved, the client sends it to `POST /api/offline/cursor` with optional
  `force_word_ids` and `force_topic_ids` for locally edited rows. Responses contain an updated
  cursor, changed rows, permanent removal IDs and public config. A stale or unsupported cursor
  returns `409 offline_cursor_reseed` and the client fetches a fresh snapshot.
  New clients request `cursor_version=2`. Version 2 validates PostgreSQL revision
  checkpoints and returns bounded pages with `has_more`. The device persists
  unfinished pages and publishes their combined changes when the refresh finishes.
  An interrupted long catch-up resumes its last saved page.
- `POST /api/offline/changes` applies one word/topic create, update, soft-delete
  or restore. Requires a UUID operation ID, entity type, action, entity ID,
  data and previous values. Creates use a temporary negative ID; the response
  supplies a positive server ID for dependent edits. Malformed prior topic
  lists and missing affected-word IDs return 422. The device keeps an edit
  queued if the server returns an invalid receipt.
- `POST /api/offline/changes/batch` accepts up to 24 updates to distinct existing
  words in one learning language. Each operation commits with its own receipt
  and returns its own status, so a rejected edit leaves independent edits eligible
  to sync. Creates, same-item dependencies, and topic operations use the single endpoint.
- `GET /api/offline/identity` returns the authenticated catalog epoch. Offline change
  and recall uploads can bind to it with `X-Lexora-Catalog-Epoch`. The write transaction
  holds that epoch stable until commit and rejects stale identities with
  `409 offline_catalog_mismatch` before changing data. Version 2 word and topic
  uploads also send `X-Lexora-Catalog-Revision` and `X-Lexora-Catalog-Checkpoint`
  so a database rewind cannot reuse an old cursor to acknowledge edits.
  On an active PostgreSQL journal, existing-item edits from older clients must
  match the original creation time and item name when no checkpoint is sent.
- Updates compare previous values for every edited field (and deletion state).
  Deletion/restoration compares the complete item. Topic deletion/restoration
  also checks its affected words, so newer server edits are not silently lost.
  Conflicts return `409` and leave local edits queued. Invalid payloads return `422`.
  With `X-Lexora-Conflict-Details: true`, eligible update conflicts include
  `offline_edit_conflict`, the canonical item and the base/device/server values of conflicting fields.
  When an edited value already matches the normalized server value, the server accepts that
  field without a conflict. Other edited fields keep their usual checks.
- Content, learning history and an idempotency receipt commit together. Retrying
  the same UUID and payload returns the original result; reusing the UUID for a
  different payload is rejected. Migration `20261017_0012` adds the receipt table.
  Preserve receipts during image rollback; deleting them loses retry protection.
- These POST routes keep normal session and CSRF protection. Offline data never
  supplies authentication to the server. A fresh sign-in may be needed to sync.

The frontend's My Lexora → Offline control explicitly saves the complete
copy in IndexedDB. Word/topic CRUD, Trash restoration, filters, pagination and
knowledge ratings use that copy and a durable outbox. Temporary IDs and dependent
topic links are remapped after acknowledged creates. Web Locks serialize writes
across tabs; a BroadcastChannel refreshes other tabs. A failed download/write must
not replace pending edits. Sign-out removes the local copy, with confirmation if
changes are unsynced. Offline sign-out queues server logout. Reconnect, window
focus, session checks and sign-in retry it under the device lock even if IndexedDB
cannot open. A failed retry keeps the marker and prevents reusing the old session.
A delayed session reply must not renew revoked offline access or replace a newer login.

The service worker caches only the built app shell and static assets, never auth
or API responses. Navigations try the network before the cached shell, preserving
normal release freshness. On activation the worker retains the current shell and
one previous shell so open tabs can still fetch their original static assets.
HTTPS (or localhost), IndexedDB, service workers and
Web Locks are required. Browser storage can be evicted; the offline dialog offers
a password-encrypted `.lexora-backup` file for library recovery and pending
operations. Older JSON backups are still readable.

Saving first copies the current Daily Word Mix, including its progress.
The protected `GET /api/stats/learning/offline-practice` also supplies the catalog
identity, recall attempts across learning and translation languages, and recent
Mix review dates. Recall history and queued answers remain available for sync;
answers for locally created words upload after their server IDs are assigned. In saved
mode, New set draws from active words in the selected library using the saved
mix size, levels, CEFR filters, cooldown and topic balance. Completion stays
on that device. Word ratings
still sync to the server with their original recorded time. Mix rating history
contributes to the shared repeat cooldown. On iOS, single-word ratings and
favorites write the changed word and the queue, and practice completion writes
only the mix state. Full offline reads and
backups include that state. AI enrichment, server Excel
import/export, historical stats and permanent Trash purge require internet.
Speech uses the device's installed voices. New app builds cache a versioned shell;
offline use keeps the last downloaded build until an online reload.

On mobile word cards, a deliberate horizontal swipe or primary mouse drag of at least 72px marks
Strong on the right and Parked on the left. Vertical scroll, interactive buttons,
screen-edge navigation and short/cancelled swipes retain their normal behavior.
The card follows the pointer with a Strong/Parked label, then returns to its
position when released. Losing an inner link's implicit touch capture must not
cancel the card's gesture; only loss of the card's own capture does.

Saved copies remain usable when session checks time out or return server errors;
explicit authentication failures still require sign-in. Sync network requests run
outside the local storage lock so browsing and edits stay responsive. Each saved
replica has an optional local revision token: discard a downloaded snapshot if a
tab changed the copy during that download, then sync the newer changes first.
Undo remains available for eight seconds. Visible review pages stay stable after
knowledge changes, including when sync confirms the same rating with a server
timestamp. Sorting and filtering refresh on the next explicit navigation.

The Offline screen shows uploads, rejected edits and pending library refreshes.
Rejected edits stay saved until retried or explicitly discarded. Keeping the server's
version updates the cached item from the conflict response before refreshing the library.
The client saves receipt and cursor metadata separately from cached rows when the rows
did not change.
Foreground devices retry failed catalog refreshes and accept unrelated server rows
while an edit waits for review. A pending edit retains its local row and dependencies.
Relative bulk topic changes rebase onto the current membership. An unsent delete and
restore of the same word cancel locally. Uploads already attempted retain their receipts.

New backups record the catalog epoch and stage unsent recall until explicit resume
verifies the library. A backup with pending work and no verified identity remains
available for read-only review and re-export. Export and restore share a 128 MiB limit.
The first offline download can finish if the optional Daily Mix request times out.
Expired saved mixes renew on the next open. Offline access follows a seven-day window
after successful online verification and ends when a session rejection is observed.

## Recall Practice

- `GET /api/stats/learning/recall` returns attempt history for the selected language pair.
- `POST /api/stats/learning/recall` accepts up to 100 UUID-keyed outcomes across language pairs.
  Identical receipt replays are acknowledged. In a journaled catalog, new outcomes are
  checked against the word's original `word_created_at` and any catalog checkpoint sent
  with the answer. A changed checkpoint blocks that batch. An answer with missing or
  mismatched word identity is returned in `unverified_ids` and kept on the device.
  Verified attempts for permanently removed words are discarded.
- The Offline screen shows unsent and rejected recall attempts. A rejected attempt is kept
  for manual retry while valid attempts continue. JSON backups include unsent recall IDs and origin evidence,
  and restored attempts wait for the user to resume sync.
  Rejected outcomes are excluded from metrics and due practice and can be discarded
  individually. A full server history read removes purged acknowledged records.
  New timestamps more than five minutes ahead are rejected and due practice ignores
  future timestamps while the server clock catches up.
- `GET /api/stats/learning/recall/due` returns up to ten active, translated, non-Parked cards.
  Daily practice in Daily Word Mix uses this route online or the saved library and local
  attempts when available. Pending answers also affect the online deck after
  an upload failure. A missing offline copy produces a retryable error.
  Practice and library coverage require nonblank translations in the selected
  language. Definition coverage uses the same language as the word list.
  Within each learning and translation language pair, replay
  chronological outcomes with FSRS-6 defaults (90% retention, Good/Again, no fuzz or
  learning steps). Missed cards that are due take precedence, then other due cards,
  then new Weak or unrated cards. The minimum gap is one day. The next review time
  derives from history. Replaying it never rewrites a knowledge level or prior event.
  Recall, typed English sentence gaps and listening all require explicit self-assessment.
  English gaps require a whole term in an example. Listening uses the recording if
  available and falls back to device speech. The user can switch modes before reveal.

## Auth

- `POST /auth/login` — validates password, sets `session` cookie, returns `csrf_token`.
- `POST /auth/logout` — deletes `session` cookie.
- `GET /auth/session` — validates existing session cookie and returns a CSRF token.

## Health And Public Config

- `GET /health` — service health.
- `GET /api/config/public` — public non-secret config values for frontend use.

## Topics

- `GET /api/topics` — list topics.
- `GET /api/topics/sidebar-stats` — counts each word once per ancestor within
  the current language. The database groups memberships before returning totals.
  Empty topics have count zero. Only levels 1, 3 and 4 contribute to progress.
- `GET /api/topics/audit` — topic refinement/audit summary.
- `GET /api/topics/{topic_id}` — get one topic.
- `POST /api/topics` — create topic.
- `PUT /api/topics/{topic_id}` — update topic.
- `POST /api/topics/{topic_id}/split-plan` — build a read-only topic split plan.
- `DELETE /api/topics/{topic_id}?delete_words={bool}` — soft-delete topic.

Obvious errors from router code include `400` for invalid topic data, `404` for missing topics, and `409` for conflicts such as duplicate names/slugs or active children.

Topic writes and Trash purges acquire the shared word writer lock before the
language lock. Lifecycle decisions reload current names, parents and word/topic
relationships under these locks. An update or deletion requires a topic outside
Trash. Restore requires one still in Trash. If a concurrent operation changed
that state, the topic route returns 404 without applying the second request's
word options. A newly shared word survives removal of its original topic
unless the user chose to delete shared words. Restore requires an undeleted
parent for a child topic and an undeleted topic for a word. A purge selects
candidates after pending restores finish.

Only links in the same learning library count toward word membership, topic
deletion and restoration, including offline sync. Replaying an accepted offline
operation ID returns its receipt. A new restore against an already active item
returns 409 during sync.

Name uniqueness and exact-name import resolution use Unicode case folding
(for example, `Straße` and `STRASSE` conflict).

## Words

Word create/update and bulk-input schemas validate CEFR (A1–C2), register and
countability against the canonical choices before writing. Invalid choices and an
explicit null update language return `422`. AI import schemas validate the same
choices. Omitting `register` leaves it out of an update. Explicit null clears it.
The public JSON key is `register` in both AI formats. Naive legacy export
timestamps are interpreted as UTC for stale checks.
Search treats SQL pattern characters (`%` and `_`) as literal text.

Knowledge categories are `1` Weak, `3` Okay, `4` Strong and `5` Parked (or null
for unrated). Basic (`2`) is retired. Request payloads, old spreadsheet imports
and scalar/repeated knowledge filters normalize legacy `2` to Okay (`3`). New
exports and UI choices offer only the four categories. Stats retain `level_2: 0`
for compatibility with older clients. The former Basic review quota is added to
Okay, preserving the configured Daily Word Mix size.

Migration `20261017_0011` updates current ratings (including deleted words) and
both level fields in existing progress events. It preserves IDs, timestamps,
sources, topic links and queue completion. A former `2 → 3` event becomes `3 → 3`;
the record remains, but no longer counts as an improvement between categories.
Take a full recoverable database backup before applying: schema downgrade cannot
separate merged ratings. Restore the backup to recover the original distinction.
Deploy backend/migration and frontend together; keep the old image for rollback.

- `GET /api/words` — paginated list with optional `topic_id`, `search`, `pos`, `cefr`, `level`, `completeness`, and `sort` (term/level/CEFR ascending or descending, newest, oldest). Default API sort remains `term-asc`; `level-asc` orders by knowledge, then A1–C2, term, and ID before pagination. Parked/unrated words follow Weak, Okay and Strong. Search includes term, translation, definition, example, transliteration, pattern, notes and verb forms. Filter grammatical labels with `pos` or `positions`. Favorites combine with single-topic and multiple-topic filters. A complete word needs a part of speech, readable definition and translation in the selected translation language, and at least one nonblank example.
- `GET /api/words/summary` — filtered `total`, `scope_total` and `level_counts`, excluding deleted words and counting each word once regardless of its topics. Accepts the same search, knowledge, POS, CEFR, topic/subtree, completeness and Favorites filters as the word list; without filters it covers the selected language's whole library. Both totals cover the matching scope. Level key `0` represents unrated words.

`GET /api/words` also accepts repeated `levels`, `positions`, `cefr_levels`, and
`topic_ids` parameters. Values within a group are ORed; groups are ANDed.
Selected topics include their active descendants and intersect a scoped
`topic_id` when present. Legacy scalar filters remain supported. `then_sort`
selects a secondary sort using the same values as `sort`, or `none`; alphabetical
term and ID provide stable tie-breaks before pagination. Invalid repeated filter
values or sorting choices return `422`.
Word-list pagination defaults to 50 entries and accepts `page_size` from 1 to 200.
The website offers 50, 100 and 200 entries per page on mobile and desktop.
`include_sequence=true` additionally returns `ordered_ids`: a lightweight snapshot
of every matching Word ID in the same sort order. The total and displayed page
use that one sequence. Loading details rechecks language and Trash status. Main/bulk list navigation keeps
this snapshot across rating changes, so Prev/Next cannot skip unseen words when
live filter membership or sorting changes. Full word content stays paginated.
Saved offline lists provide the same optional field from their local copy.
Word creates and edits reject unknown parts of speech, duplicate confusable
entries, nonpositive topic IDs and overlong IPA, URL or verb form values with
`422`. Existing links to synonyms, antonyms and confusable words survive list
reordering. An edit that reaches the server after a word moves to Trash returns
`404`. Word edit forms send only fields changed from their initial draft. Untouched
ratings and content are omitted; no-op saves do not create offline operations.
The editor and local offline changes reject non-integer/non-positive frequency
ranks before queuing an operation. Unknown/deleted topic filters match no local
words, rather than dropping the filter. Quick Add clears AI-filled translations
when the term changes, preserves manual translations, and waits for requested
topic creation before enabling Save or accepting keyboard submission.
- `PATCH /api/words/batch` — atomically changes ratings and/or topic links for
  selected words. Rating changes record normal manual review events; unchanged
  ratings do not add events. Topic IDs must exist outside Trash, and each affected
  word must retain an active topic. Empty actions, invalid IDs and conflicting
  add/remove requests return `422`. Missing or trashed topics and attempts to
  remove the last active topic return `400` before any batch changes are saved.
  Membership changes advance the word timestamp so older AI exports become
  stale. Offline bulk edits resolve local IDs before deduplicating the
  selection and checking for conflicting topic operations.
  The bulk screen preserves selection during rating-only
  updates and prevents overlapping individual/bulk saves for the same word.
- `GET /api/words/export/xlsx` — topic workbook; `layout=flat` exports one row per Word ID.
- `GET /api/words/import/xlsx/template` — blank flat workbook with current topics.
- `POST /api/words/import/xlsx/preview` — multipart `file`, `mode=add|content` (default add), `minimum_translations=0..20` (default four). Returns all issues, counts, before/after entries and a valid batch UUID/hash. Does not change vocabulary.
- `POST /api/words/import/xlsx/apply` — JSON `batch_id`, `plan_hash`; atomically applies the reviewed plan preserving progress. Retries return its receipt; stale/expired previews return 409.
- `GET /api/words/import/xlsx/{batch_id}/recovery` — recovery record for a completed import.
- `POST /api/words/import/xlsx` — deprecated immediate import; returns 409 requiring preview/apply.

Workbook contracts: [bulk-workbook-import.md](bulk-workbook-import.md).
- `GET /api/words/export/ai-review` — export a topic page for AI review.
- `POST /api/words/import/ai-review` — import AI review payload.
- `GET /api/words/{word_id}` — get one word.
- `POST /api/words` — create word.
- `PUT /api/words/{word_id}` — update word.
- `DELETE /api/words/{word_id}` — soft-delete word.
- `POST /api/words/suggest-topic` — suggest a topic via the configured model.
- `POST /api/words/bulk` — bulk create/import words; protected by `X-Api-Key`.

Obvious errors from router code include `400` for invalid input, `404` for missing words/topics, `409` for duplicate word/topic conflicts, and model-related `5xx`/`422` errors for topic suggestion.

## Smart Review

- `GET /api/smart-review` — get or create active queue; returns `503` when disabled.
- `POST /api/smart-review/refresh` — regenerate queue; returns `503` when disabled.
- `POST /api/smart-review/items/{item_id}/complete` — complete queue item. The
  optional `compact=true` returns only `queue_id`, `item_id`, `completed_count`
  and `completed_at`, avoiding a reload/serialization of every word. Omitting it
  preserves the full queue response for existing clients.

Queue lookup and generation serialize per learning language, so concurrent first
reads share one active queue. Completion responses update cached completion fields
without replacing newer word edits. Daily Mix uses the saved page-size preference
unless its URL explicitly selects another size; swipe details retain the return
location and queue sequence.

Temporary completion failures have bounded retries because completion is
idempotent. A refetched completed item clears its warning; failures from a
replaced mix are not offered for retry. Saved copies reject completion against
expired or inactive sets with 404 and renew the set on the next read.

When a rating or favorite response is lost, the client reads the word back
within its write queue. It accepts a matching ID and single changed field
without repeating the write. A failed check, an explicit authentication or
validation rejection, or a mixed content edit cannot confirm success.

## AI Curation

All current curation docs should use schema `lexora.ai-curation.v2`.

- `GET /api/ai-curation/topics` — paginated topic list.
- `GET /api/ai-curation/topics/{topic_id}/words` — full paginated word export.
- `GET /api/ai-curation/topics/{topic_id}/export` — full or lean export.
- `POST /api/ai-curation/import` — dry-run or apply v2 curation payload.

Export query params include `lean`, `needs_examples_only`, `page`, and `page_size`.
Topic counts include undeleted words in the topic's learning language.
An out-of-range page returns an empty list with the matching total, including
when the requested offset is larger than a database integer.
Both AI formats restrict word reads to the selected learning library and source
subtree. Imports take the word writer lock before checking exported timestamps.
The full v2 format supports `pronunciation_ipa` on export, create and update.
See [AI curation workflow](ai-curation-workflow.md) for request limits and examples.

## Trash

- `GET /api/trash/words` — list deleted words.
- `GET /api/trash/topics` — list deleted topics.
- `POST /api/trash/words/{word_id}/restore` — restore deleted word.
- `POST /api/trash/topics/{topic_id}/restore` — restore deleted topic.
- `DELETE /api/trash/purge?force={bool}` — hard-delete expired trash, or all trash with force.

Topic restoration returns `409` when an active topic already has the same name.
The deleted topic and its words remain in Trash on conflict.

## Stats

- `GET /api/stats/learning` — current knowledge ratings, app usage, Study List and Daily Mix rating history, distinct words and attempts by UTC period, and server-recorded Daily Mix activity. Okay or better uses the Weak, Okay, and Strong groups as its denominator.
- `GET /api/stats/learning/revisit?group=weak|unreviewed|downgraded&page=1` — active entries to revisit. Repeated setbacks count two or more downgrades in the last 30 UTC days.
- `GET /api/stats/learning/revisit/practice?group=weak|unreviewed|downgraded&page=1` — up to ten entries on the selected revisit page with translations in the selected language. Recall outcomes are saved on the device.
- `GET /api/stats/library` — vocabulary and topic counts, enrichment in the selected translation language, active entries by creation month, and recorded-study coverage. Both topic views roll up linked descendants without double-counting within a parent.
- `GET /api/stats/library/entries?gap=translation|no-examples|needs-examples|no-topic|multiple-topics&page=1` — active entries matching a readiness or topic metric.
- `GET /api/stats` — combined statistics for earlier clients.
- `POST /api/stats/usage` — record usage event.

Monthly additions include every source in the active, language-scoped library,
including imported words, grouped by each word's saved `created_at` month. This
is a creation-date view of the current library, not an audit of import execution
dates; deleted words are excluded. Daily `reviewed` counts distinct word IDs
within each day (a word reviewed on two days counts twice in a period total).
Improved/downgraded values count level-change events and need not sum to reviewed.
The UI labels this total "Word reviews" and displays Okay-or-better as a percent.

Retention `strong_words` counts only Strong (`4`), separately from Okay-or-better.
Topic statistics include all active descendants, deduplicating words linked to
multiple descendants or both a parent and a child, as the sidebar does.
Parking/unparking still records review activity, but does not count as learning
improvement or regression in daily, retention, topic or efficiency metrics.

## Mounted Routers

Confirmed in `backend/app/main.py`:

- `health`
- `auth`
- `words_agent_router`
- `topics`
- `words`
- `words/suggest`
- `smart_review`
- `trash`
- `stats`
- `words/ai_curation`
