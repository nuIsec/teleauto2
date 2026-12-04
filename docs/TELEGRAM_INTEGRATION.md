# Telegram Integration Architecture

TeleBridge maintains two strictly separated Telegram integration services so Bot API workflows and user-authorized MTProto sessions never mix credentials or authentication boundaries.

## 1. Telegram Bot API Service

- **Module**: `server/src/integrations/telegram.ts` (`TelegramBotClient`)
- **Credentials**: `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` (configured via environment variables or encrypted overrides in Platform Settings).
- **Capabilities**:
  - Public community inspection (`getChat`, `getChatMemberCount`, `getChatAdministrators`)
  - Opt-in invitation link generation (`createChatInviteLink` with `creates_join_request: true`)
  - Join-request review (`approveChatJoinRequest`, `declineChatJoinRequest`)
  - Verified webhook ingestion (`/api/telegram/webhook`)

## 2. Telegram MTProto API Service

- **Client Manager**: `server/src/integrations/telegramMtproto.ts` (`MtprotoClientManager`)
- **Session Security**: `server/src/services/mtprotoSessionService.ts`
- **API Routes**: `server/src/routes/mtprotoRoutes.ts` (`/api/mtproto/*`)
- **Credentials**:
  - `TELEGRAM_API_ID` (positive integer obtained from `https://my.telegram.org/apps`)
  - `TELEGRAM_API_HASH` (32-character hex hash obtained from `https://my.telegram.org/apps`)
  - `TELEGRAM_MTPROTO_TIMEOUT_MS` (optional timeout in ms, clamped between 1000 and 60000; default `10000`)
  - Read **exclusively** from server-side environment variables; never exposed to the browser, API payloads, error messages, or logs.

### Connection & Lifecycle Management

- Credentials are validated on startup (`validateStartupConfig`) and before every MTProto client initialization (`validateMtprotoCredentials`).
- `MtprotoClientManager` caches active per-account clients keyed by `${userId}:${accountId}` and tracks pending connection promises to prevent duplicate concurrent initialization.
- All connection and RPC calls execute inside configurable timeout guards (`withTimeout`).
- `server.ts` calls `await getMtprotoManager(conn).shutdownAll()` during `SIGINT`/`SIGTERM` shutdown to disconnect and destroy active clients cleanly.

### Authentication & Session Security

- **Explicit User Authorization**: `POST /api/mtproto/auth/start` requires `explicitAuthorization: true` and uses Telegram's official `sendCode` flow. Verification codes and phone numbers are never written to application logs.
- **Confirmation Gate**: `POST /api/mtproto/auth/verify` requires `confirmAccountLink: true` and consumes a single-use, 5-minute encrypted challenge row (`telegram_mtproto_challenges`).
- **2FA Safety**: If Telegram returns `SESSION_PASSWORD_NEEDED`, the flow stops cleanly and never prompts for or transmits a Telegram cloud 2FA password.
- **Encryption at Rest**: Linked MTProto `StringSession` payloads are encrypted using `ENCRYPTION_KEY` via AES-256-GCM (`iv:authTag:ciphertext`) in the `telegram_accounts` MySQL table.
- **Strict Ownership Isolation**: Every lookup, connection check, revocation, and disconnection query filters by both `accountId` and `req.authUser.id`. Session strings are never returned to the frontend.
- **Revocation & Disconnection**:
  - Revoking a session (`POST /api/mtproto/accounts/:id/revoke` or `/api/admin/mtproto/accounts/:id/revoke`) evicts the cached client, scrubs `encrypted_session`, and sets `account_status = 'revoked'`.
  - Disconnecting (`DELETE /api/mtproto/accounts/:id`) attempts remote `auth.LogOut`, destroys the local client, overwrites and deletes the MySQL record, and writes a sanitized audit log.

## 3. Compliance Boundaries

- Only explicitly authorized user account operations permitted by Telegram are supported.
- Unauthorized scraping, unsolicited bulk messaging, forced channel/group membership additions, and restriction-bypass techniques are strictly prohibited.
