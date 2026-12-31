# Implementation status: audit fixes and new modules (30 Dec 2026)

This tracks the work against the consolidated audit (PG-01 to PG-45) and the feature brief: media uploads, multi-platform publishing, unified inbox and email marketing. **Done** means implemented and verified as described in the Evidence column. **Partial** and **Open** items say what is left.

## 1. Audit items

| ID | Issue | Status | What changed | Evidence |
|---|---|---|---|---|
| PG-01 | API-key restrictions bypassable by route case | Done | Path normalised (decode, lowercase, collapse `//`, strip trailing `/`) before the block-list check | Unit tests `test/guards.test.ts` |
| PG-02 | Unsafe same-origin media serving | Done | Uploads sniffed by magic bytes; type and extension come from the bytes; served with `nosniff`, CSP `sandbox`, CORP; unknown types as attachments | Live: HTML-as-PNG rejected (400); headers checked |
| PG-03 | Refresh rotation not atomic | Done | Conditional `updateMany` must claim exactly one live token | Code review, typecheck |
| PG-04 | OAuth state not consumed atomically | Done | State row is deleted on use; only the request that deletes it proceeds | Code review |
| PG-05 | Password-reset token race | Done | Token claimed in a transaction with a conditional update | Code review |
| PG-06 | MFA recovery code reusable | Done | Single SQL `array_remove … WHERE hash = ANY(...)` must affect one row | Code review |
| PG-07 | Cross-table tenant consistency | Partial | New tables carry `workspaceId` with FKs and every query filters by workspace; composite tenant FKs on legacy tables not added | Open: schema-wide composite FKs |
| PG-08 | Platform admin lacks role and audit | Partial | `AuditLog` table plus a global interceptor logging admin mutations, deletes, account deletion, campaign sends and bulk replies (field names only) | Dedicated platform-admin role still open |
| PG-09 | Billing events claimed before processing | Done | Event recorded only after its handler succeeds; duplicate delivery skipped | Code review |
| PG-10 | AI credits check-then-increment | Done | One conditional `UPDATE … RETURNING`; refunded if the AI call fails | Code review |
| PG-11 | Account quota race | Done | `pg_advisory_xact_lock` per workspace around connect | Code review |
| PG-12 | Invoice numbering not atomic | Done | Number and invoice created in one transaction; duplicate returns the existing invoice | Code review |
| PG-13 | Missing FK relations | Done | RefreshToken→Workspace, ThreadPresence→User/Workspace, MutedContact→SocialAccount, with orphan cleanup in the migration | Migration applied; `prisma migrate diff` clean |
| PG-14 | Inbox assignee/mute/presence relations | Done | Assignee FKs (`SET NULL`) on Conversation and Comment | As above |
| PG-15 | Counters lack constraints | Done | `CHECK (… >= 0)` on credits, unread, post counters, votes, invoice sequence, attempts, media size | Migration |
| PG-16 | Hard deletes not audited | Done | Every `DELETE` request is written to `AuditLog` | Code review |
| PG-17 | Reply target in another thread | Done | Reply target must descend from the thread root | Code review |
| PG-18 | Nullable message IDs defeat dedupe | Done | `Message.externalId` required; id-less messages get a stable content hash; outbound placeholders adopt the real id on sync | Unit tests `test/message-key.test.ts` |
| PG-19 | Older inbox records omitted | Done | Database-side search plus `before` cursor; UI "Load older conversations" | Live API 200 |
| PG-20 | Draft reschedule doesn't schedule | Done (by design) | Moving a draft sets its date but keeps it a draft so plan checks run when it is scheduled; the UI now says so instead of "rescheduled" | Typecheck |
| PG-21 | Edit vs publish race | Done | Edit is a compare-and-set on `updatedAt` and status inside a transaction | Code review |
| PG-22 | TikTok async treated as published | Done | New `PROCESSING` target state, polled until done (24 h timeout); shown as "Processing on platform" | Needs live TikTok credentials to verify |
| PG-23 | Unsupported engagement features | Done | Per-platform capability matrix (API + inbox "Platform support" dialog); unsupported actions return 422 with the reason, never fake success | Live API; UI checked |
| PG-24 | Google-only users can't delete account | Done | "Confirm with Google" re-auth (10-minute proof cookie) replaces the password prompt | Needs live Google OAuth to verify end to end |
| PG-25 | Upload completion not verified | Done | `/media/complete` checks the key prefix, object existence, size, content type and first bytes | Needs S3/Blob credentials to verify live |
| PG-26 | Initial sync status not durable | Done | `lastSyncStatus` and `lastSyncError` saved per account; shown on Connect with Retry | Typecheck |
| PG-27 | Infinite spinner on API errors | Done | App shell shows an error with Retry for non-401 failures | Typecheck, build |
| PG-28 | Remote media delete failures ignored | Done | Storage failure returns 503 and keeps the record; files used by drafts or scheduled posts need confirmation | Live: delete then 404 (db driver) |
| PG-29 | Notification delivery failures swallowed | Done | Email notifications go to a `NotificationEmail` outbox with retries (max 5); errors logged | Cron returns notification counts |
| PG-30 | Keyboard/focus/ARIA | Partial | New screens use roles, labels and `aria-pressed`/`aria-selected`; app-wide pass not done | Open |
| PG-31 | Inconsistent pagination | Partial | New endpoints use cursors (`nextCursor`); legacy endpoints unchanged | Open |
| PG-32 | Dependency advisories | Partial | Next 14.2.18 → 14.2.35; non-breaking `npm audit fix` in both apps (critical `cross-spawn` fixed). Remaining: NestJS 10→12, Next 14→16, nodemailer, zod 4, @vercel/blob 3 (all major) | `npm audit`: API 14, web 6 remaining |
| PG-33 | Build needs remote Google Fonts | Accepted | `next/font/google` downloads Inter once at build and serves it from the app's domain; browsers make no Google requests. CI has network access | Build passes |
| PG-34 – PG-36 | Architecture (global modules, large services, unsafe casts) | Open | Not refactored in this pass, to avoid risk | — |
| PG-37 | Sequential sync | Done | Accounts synced 3 at a time | Code review |
| PG-38 | Per-record sync writes | Done | `createMany` plus updates only for changed rows | Code review |
| PG-39 | Analytics filtering in memory | Open | — | — |
| PG-40 | Composite indexes | Partial | Added `Comment(socialAccountId, externalPostId)` and indexes on every new table | Further indexes need production query stats |
| PG-41 | No unit test suite | Done | `npm test` in `apps/api` (node:test): CSV, file sniffing, templates, unsubscribe tokens, API-key guard, message keys: 22 tests | 22/22 pass |
| PG-42 | E2E docs disagree | Partial | This document records what was run; `scripts/e2e-local.mjs` not extended | Open |
| PG-43 | No CI | Done | `.github/workflows/ci.yml`: schema validate, migrate on empty Postgres, drift check, typecheck, tests, builds, audit (report-only) | Runs on next push |
| PG-44 | Docker/runtime limitations | Open | — | — |
| PG-45 | Port and docs inconsistencies | Done | Web is 3002 everywhere (`WEB_URL` default, `.env.example`, README) | — |

## 2. Feature work

### Post and profile image upload
Local tests showed the upload code itself worked. Production failed because the `local` driver writes to Vercel's temporary disk, and absolute URLs broke when `WEB_URL` changed. Fixes:
- New `db` storage driver (files in Postgres, up to `DB_MAX_UPLOAD_MB`, default 4 MB). It is picked automatically on Vercel or serverless when no Blob or S3 storage is configured; `local` is never used there.
- Stored URLs are root-relative (`/api/uploads/…`, `/api/media/file/…`); old absolute URLs are rewritten for display (`mediaSrc`) and for publishing (`absoluteMediaUrl`).
- The browser checks type and size against `/api/media/config` before uploading and shows real progress. Drag-and-drop and paste work in the composer, there is a 10-file cap, and broken images show "Unavailable".
- Verified: a real PNG uploads; HTML disguised as PNG and HEIC are rejected with clear messages. With the db driver: byte-identical round trip, public serving with safe headers, path traversal returns 404, files over 4 MB rejected, and the file returns 404 after delete.

**"Banner image upload":** the codebase has no banner or cover image feature (the only "banners" are UI alert strips). The fixes cover every image upload path that exists: post media and profile photo. **Please confirm which banner you mean** (a workspace cover, a profile header, or something else) so it can be built.

### Multi-platform publishing
Existing composer (platform selection, per-platform options, schedule or publish now, per-target status) hardened with:
- idempotent post creation;
- race-safe edit, publish and reschedule;
- per-target `PROCESSING` state for async platforms (TikTok);
- media URLs made absolute for the platforms.

Not verified live: no social accounts are connected in the test environment.

### Unified inbox
- Multi-platform filter.
- Multi-select with **bulk reply**: one text sent to up to 50 threads, each through its own platform, with a per-thread result (Sent, Failed or Not supported).
- Bulk resolve and mark read.
- Platform support matrix.
- Per-thread **delivery log**.
- Idempotent replies via request keys, with a 3-attempt cap per request.
- Cursor pagination.

Verified through the API (capabilities, validation, unknown thread reported as Failed). Not verified against real platforms: no accounts connected.

### Email marketing (new)
See [EMAIL_MARKETING.md](EMAIL_MARKETING.md). Verified end to end against a local SMTP server:
- CSV analyse and import, with invalid, duplicate and no-consent rows reported;
- idempotent campaign creation;
- CSV recipients de-duplicated on re-upload;
- personalised preview with fallbacks;
- test email;
- send now: 2 sent; a 550 recorded as Bounced and auto-suppressed; sending again refused (409);
- scheduled send runs via `POST /api/cron/email` only when due; cron without a secret returns 401;
- `List-Unsubscribe` and one-click headers present;
- unsubscribe: GET shows a confirmation, one-click POST suppresses, tampered token returns 400;
- cancel, delete, and a bad webhook token returns 401;
- without SMTP, send and test return 503 and the UI explains why.

UI checked in Chrome: list, wizard with CSV validation, form errors, draft detail, per-recipient preview.

## 3. Tests run

| Check | Result |
|---|---|
| `apps/api`: `npm run typecheck`, `npm test`, `nest build` | Pass (22/22 tests) |
| `apps/web`: `npm run typecheck`, `npm run build` (includes lint) | Pass |
| Prisma: migrations applied, `migrate diff` (no drift) | Pass |
| API smoke tests (uploads, email, inbox, cron) | Pass, see section 2 |
| Browser checks: email list, wizard, campaign page, inbox dialogs, composer upload | Pass |
| Narrow-screen (390 px) layout | Not measured: the browser window could not be resized, and the app correctly refuses to load in an iframe. Layouts use wrapping and scroll containers; check on a phone before launch |

## 4. Missing credentials and permissions (blockers for live verification)

| Needed for | Values |
|---|---|
| Sending email | `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MARKETING_EMAIL_FROM` with SPF/DKIM/DMARC on the domain; `COMPANY_ADDRESS`; `EMAIL_WEBHOOK_SECRET` plus the provider webhook |
| Production media | `BLOB_READ_WRITE_TOKEN` (Vercel Blob) or `S3_*`, needed for videos and files over 4 MB; the db driver covers images without them |
| TikTok, Threads, Pinterest | Client ID and secret for each, plus approved app review / scopes (TikTok Content Posting API audit; Pinterest Standard access) |
| Meta, X, LinkedIn, Google | Configured locally; live publishing and inbox need connected test accounts and, for Meta, `pages_messaging` and `instagram_manage_messages` approval; X DMs need the Pro tier |
| AI features | `ANTHROPIC_API_KEY` |
| Scheduler | GitHub secrets `API_URL` and `CRON_SECRET` (the workflow now also calls `/api/cron/email`) |

## 5. Deployment steps for this change

1. `npx prisma migrate deploy` (two new migrations; the first cleans orphan rows before adding FKs and constraints).
2. Set the new env vars (see `apps/api/.env.example`): `STORAGE_DRIVER` (or leave empty for automatic), `DB_MAX_UPLOAD_MB`, `MARKETING_EMAIL_FROM`, `EMAIL_DAILY_LIMIT`, `EMAIL_RATE_PER_MINUTE`, `EMAIL_WEBHOOK_SECRET`.
3. Make sure the scheduler calls `/api/cron/email` every 5 minutes.
