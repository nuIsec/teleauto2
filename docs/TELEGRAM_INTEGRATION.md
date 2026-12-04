# Telegram Integration Architecture & Behavior

TeleBridge separates **Telegram Bot API**, **Telegram MTProto (GramJS)**, **entity resolution**, **domain services**, **database repositories**, and **CSV export pipelines** so credentials, permissions, and data boundaries remain strictly enforced.

## 1. Bot API vs. MTProto Capabilities

### Telegram Bot API (`server/src/integrations/telegram/botApiClient.ts`)
- **Credentials**: `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` (environment variables or encrypted Platform Settings overrides).
- **Supported Operations**:
  - Public chat inspection (`getChat`, `getChatMemberCount`, `getChatMember`, `getChatAdministrators`).
  - Opt-in invitation link generation (`createChatInviteLink` with `creates_join_request`).
  - Join-request moderation (`approveChatJoinRequest`, `declineChatJoinRequest`) using precision-safe string IDs.
  - Verified webhook ingestion (`POST /api/telegram/webhook`).
- **Bot API Limitations**: Telegram Bot API never provides a method to list regular subscribers of a broadcast channel or full participant lists of arbitrary groups. Bot API precision-safe JSON parsing (`parseJsonPreservingLargeIds`) quotes 15+ digit integers prior to `JSON.parse` so 64-bit IDs never round in JavaScript `number`.

### Telegram MTProto (`server/src/integrations/telegram/mtprotoClient.ts`)
- **Credentials**: `TELEGRAM_API_ID` (positive integer) and `TELEGRAM_API_HASH` (32-char hex string) from `https://my.telegram.org/apps`, plus `TELEGRAM_MTPROTO_TIMEOUT_MS` (`1000–60000`, default `10000`).
- **Credentials Security**: Environment-only. Never exposed in HTTP responses, client bundles, error messages, or logs.
- **Supported Operations**:
  - Explicit 2-step official phone authorization (`sendCode` + `signIn`) with user confirmation gates (`explicitAuthorization: true`, `confirmAccountLink: true`). If Telegram returns `SESSION_PASSWORD_NEEDED`, sign-in terminates cleanly without requesting cloud 2FA passwords.
  - Session connection validation (`getSelfProfile` / `checkAuthorization`) updating `connectionStatus`, `lastValidationAt`, and `lastError`.
  - Community metadata & visibility checks (`channels.GetFullChannel`, `messages.GetFullChat`, `channels.GetParticipants` with `ChannelParticipantsAdmins`).
  - Authorized paginated participant retrieval (`channels.GetParticipants` with `ChannelParticipantsRecent` or `ChannelParticipantsAdmins`).

## 2. Why Reported Member Count Differs from Accessible Participant Records

Telegram intentionally separates aggregate community metrics (`memberCount` / `participantsCount`) from retrievable participant records:

1. **Broadcast Channels**: Telegram does not allow non-administrator accounts or bots to read subscriber rosters. A channel can report `133,253` members while exposing `0` regular subscriber records (and optionally public administrator records when permitted).
2. **Hidden Participants**: Supergroup owners can enable "Hide Members" (`ChannelFull.participantsHidden = true` or `canViewParticipants = false`), restricting `channels.GetParticipants` to `CHAT_ADMIN_REQUIRED` or returning `restricted`.
3. **API Pagination Windows**: Even in public supergroups where participants are visible, Telegram returns only the subset permitted by the account's authorization and official API limits.
4. **Strict UI Separation**: TeleBridge displays separate counters for **Reported Member Count**, **Available Admin Records**, **Available Participant Records**, **Total Unique Retrieved**, **Selected for Export**, and **Successfully Exported**. Export controls and sliders are strictly bounded to **actual exportable database records** and never fall back to `reportedMemberCount`.

## 3. Retrieval Jobs, Pagination, FloodWait & Recovery

- **Worker (`server/src/jobs/retrievalWorker.ts`)**: Processes `retrieval_jobs` asynchronously with checkpoint persistence (`cursorOffset`), duplicate detection, and ownership isolation (`userId`).
- **Pagination Safety**: Advances only when `nextOffset > currentOffset`. Terminates deterministically on empty pages, when `hasMore` is false, on non-advancing offsets, or on Telegram restriction errors (`PARTICIPANTS_HIDDEN`, `PERMISSION_DENIED`).
- **Rate Limits (`FLOOD_WAIT_N`)**: Schedules `floodWaitUntil` in the database and re-queues the job rather than blocking the event loop or retrying aggressively.
- **Completion States**: `queued`, `running`, `completed`, `partial`, `restricted`, `failed`, `cancelled`. Partial progress is never discarded or mislabeled as `completed`.
- **Restart Recovery**: On server boot, `RetrievalWorker.start()` recovers interrupted jobs: jobs stuck in `running` that already stored progress transition to `partial`, and jobs with no progress return to `queued`.
- **Duplicate Submission Protection**: Only one active (`queued` / `running`) job per user and community is permitted at a time (`409 DUPLICATE_ACTIVE_JOB`).

## 4. 64-Bit Telegram ID Precision

- Utilities in `server/src/utils/telegramId.ts` (`normalizeTelegramUserId`, `normalizeTelegramChatId`, `isValidTelegramId`, `formatTelegramId`, `parseJsonPreservingLargeIds`) store and transmit all Telegram user IDs (`^[1-9]\d{4,19}$`) and chat IDs (`^-?[1-9]\d{4,19}$`) as strings so negative chat IDs and values above `Number.MAX_SAFE_INTEGER` remain exact across MySQL, SQLite, JSON, UI, and CSV files.

## 5. CSV Export Reengineering

- `GET /api/telegram/communities/:id/export` supports:
  - `mode=ids_only` (`ids.csv`: validated numeric IDs, one per line).
  - `mode=structured` (`participants.csv`: UTF-8 with BOM, RFC-4180 escaping for commas/quotes/Unicode, formula-injection neutralization prefixing `'`, exact string IDs).
- Streams records in chunks without writing temporary disk files and persists accurate counts (`selectedCount`, `exportedCount`, `duplicateCount`, `invalidCount`) into `export_logs` alongside `X-Export-*` response headers.

## 6. Security & Data Minimization

- MTProto `StringSession` values are encrypted at rest with AES-256-GCM (`ENCRYPTION_KEY`) and scrubbed on revocation (`revoked`) or deletion (`DELETE /api/mtproto/accounts/:id`).
- Structured logging (`server/src/utils/logger.ts`) and error redaction (`server/src/utils/errors.ts`) automatically strip bot tokens, session strings, hashes, and passwords.
- All endpoints under `/api/telegram/*` and `/api/mtproto/*` enforce authenticated user session isolation, CSRF Origin/Referer verification, request IDs (`X-Request-Id`), and typed `ApiResponse<T>` envelopes.

## 7. Database Migrations

- `0001_init.sql` — Core SaaS tables, auth, subscriptions, campaigns, logs.
- `0002_telegram_mtproto.sql` — `telegram_accounts` & single-use encrypted `telegram_mtproto_challenges`.
- `0003_telegram_architecture.sql` — Adds connection health columns (`connection_status`, `last_validation_at`, `last_error`), community visibility columns (`access_status`, `participant_visibility`, `data_source`, `restrictions_json`), and `retrieval_jobs`, `participant_records`, `export_logs` tables with indexes and foreign keys.
