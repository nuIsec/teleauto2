# TeleBridge — Telegram Community Management Platform

Production-oriented Telegram community management SaaS platform built with Node.js, Express 5, Next.js 15 App Router, TypeScript, Tailwind CSS v4, and MySQL / Drizzle ORM.

## Architecture Overview

- **Unified Runtime (`server.ts`)**: Express 5 REST API server + security middleware + database-backed background workers (`CampaignWorker` & `RetrievalWorker`) + Next.js App Router frontend.
- **Database (`server/src/database/`)**: MySQL via `mysql2` connection pooling and Drizzle ORM (`drizzle-orm/mysql2`), foreign keys, indexes, and automatic versioned SQL migrations (`0001_init.sql`, `0002_telegram_mtproto.sql`, `0003_telegram_architecture.sql`) configured with separated credentials (`DATABASE_HOST`, `DATABASE_USER`, `DATABASE_NAME`, `DATABASE_PASSWORD`, optional `DATABASE_PORT`). When MySQL variables are unset in local test/preview environments, a SQLite-compatible fallback adapter executes automatically.
- **Authentication**:
  - Public users sign in via official Google OAuth 2.0 (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`).
  - Hidden administrator access at `/login-admin` using `ADMIN_EMAIL` and single-use SHA-256 hashed magic links dispatched via SMTP, with persistent IP blocking after 4 consecutive invalid attempts.
- **Decoupled Telegram Layer**:
  - **Bot API (`server/src/integrations/telegram/botApiClient.ts`)**: Official Telegram Bot API (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`) for community metadata (`getChat`, `getChatMemberCount`, `getChatMember`, `getChatAdministrators`), opt-in invite link creation, join-request review, and webhook ingestion.
  - **MTProto API (`server/src/integrations/telegram/mtprotoClient.ts`)**: User-authorized GramJS integration (`TELEGRAM_API_ID`, `TELEGRAM_API_HASH`) for explicit phone verification, account connection health, community visibility checks (`GetFullChannel` / `GetFullChat`), and documented paginated retrieval (`channels.GetParticipants`) strictly respecting Telegram visibility permissions.
  - **Domain Services & Repositories (`server/src/services/telegram/`, `server/src/repositories/`)**: Entity resolution, visibility classification, 64-bit string ID precision (`telegramId.ts`), participant normalization & deduplication, persistent checkpointed retrieval jobs (`RetrievalWorker`), and streaming CSV exports.
  - **Full Architecture Reference**: See [docs/TELEGRAM_INTEGRATION.md](docs/TELEGRAM_INTEGRATION.md).
- **CSV Pipeline (`server/src/utils/csv.ts`)**: Validates exact 64-bit numeric Telegram IDs, escapes RFC-4180 quotes/commas, supports UTF-8 Unicode metadata (`participants.csv`) and strict ID-only lines (`ids.csv`), neutralizes CSV formula injection, deduplicates, and streams exports directly without temporary disk files.

## Local Setup

1. Copy `.env.example` to `.env` and set required secrets (`DATABASE_HOST`, `DATABASE_USER`, `DATABASE_NAME`, `DATABASE_PASSWORD`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `GOOGLE_*`, `ADMIN_EMAIL`, `SMTP_*`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`).
2. Install dependencies:
   ```bash
   npm install
   ```
3. Run database migrations:
   ```bash
   npm run db:migrate
   ```
4. Run automated tests:
   ```bash
   npm test
   ```
5. Build and start:
   ```bash
   npm run build
   npm start
   ```

## AlwaysData Deployment Guide

1. **Runtime**: Select Node.js LTS (v20+ / v22+) in your AlwaysData Sites dashboard.
2. **Working Directory**: Set the application root directory to the project root.
3. **Startup Command**:
   ```bash
   npm run start
   ```
   `server.ts` binds automatically to `process.env.IP || process.env.HOST || "::"` and `Number(process.env.PORT)`. Never hardcode a port.
4. **Build & Migration Commands** (during deployment):
   ```bash
   npm ci
   npm run db:migrate
   npm run build
   ```
5. **MySQL Database**:
   Create a MySQL database in AlwaysData (**Databases -> MySQL**) and configure `DATABASE_HOST` (for example `mysql-<account>.alwaysdata.net`), `DATABASE_USER`, `DATABASE_NAME`, and `DATABASE_PASSWORD`. Versioned migrations (`0001` through `0003`) run automatically at startup or via `npm run db:migrate`.
6. **Environment Variables** (AlwaysData Environment tab):
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - `APP_URL=https://your-domain.alwaysdata.net`
   - `DATABASE_HOST=mysql-<account>.alwaysdata.net`
   - `DATABASE_USER=<mysql-username>`
   - `DATABASE_NAME=<mysql-database-name>`
   - `DATABASE_PASSWORD=<mysql-password>`
   - `DATABASE_PORT=3306`
   - `SESSION_SECRET=<64-hex-random-secret>`
   - `ENCRYPTION_KEY=<64-hex-random-secret>`
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL=https://your-domain.alwaysdata.net/api/auth/google/callback`
   - `ADMIN_EMAIL=you@yourdomain.com`
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`
   - `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_MTPROTO_TIMEOUT_MS=10000`
7. **Telegram Webhook Registration**:
   Once live over HTTPS, configure your Bot webhook URL to `https://your-domain.alwaysdata.net/api/telegram/webhook` with `secret_token` matching `TELEGRAM_WEBHOOK_SECRET`.
