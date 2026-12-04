# TeleBridge — Telegram Community Management Platform

Production-oriented Telegram community management SaaS platform built with Node.js, Express, Next.js, TypeScript, Tailwind CSS v4, and MySQL (Drizzle ORM).

## Architecture Overview

- **Unified Runtime (`server.ts`)**: Express 5 REST API server + security middleware + database-backed background campaign worker + Next.js App Router frontend.
- **Database (`server/src/database/`)**: MySQL via `mysql2` connection pooling and Drizzle ORM (`drizzle-orm/mysql2`), foreign keys, indexes, and automatic migrations (`DATABASE_HOST`, `DATABASE_USER`, `DATABASE_NAME`, `DATABASE_PASSWORD`). When MySQL credentials are omitted in local preview/test environments, an embedded local fallback adapter is used automatically.
- **Authentication**:
  - Public users sign in via official Google OAuth 2.0 (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`).
  - Hidden administrator access at `/login-admin` using `ADMIN_EMAIL` and single-use SHA-256 hashed magic links dispatched via SMTP, with persistent IP blocking after 4 consecutive invalid attempts.
- **Telegram Integrations (Independent Services)**:
  - **Bot API (`server/src/integrations/telegram.ts`)**: Official Telegram Bot API (`TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`) for public channel metadata inspection, opt-in invite link creation (`creates_join_request`), join-request approvals/declines, and verified webhooks.
  - **MTProto API (`server/src/integrations/telegramMtproto.ts` + `server/src/services/mtprotoSessionService.ts`)**: Separate user-account client using `TELEGRAM_API_ID` and `TELEGRAM_API_HASH` (read exclusively from environment variables), explicit two-step official authorization, configurable connection timeouts, duplicate-init locking, and AES-256-GCM encrypted sessions (`telegram_accounts`). See [docs/TELEGRAM_INTEGRATION.md](docs/TELEGRAM_INTEGRATION.md) for full details.
- **CSV Pipeline (`server/src/utils/csv.ts`)**: Validates numeric Telegram IDs, blocks CSV formula injection, deduplicates, and streams UTF-8 `ids.csv` directly to the browser without writing temporary files.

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
   Create a MySQL database in AlwaysData (**Databases -> MySQL**) and configure `DATABASE_HOST` (for example `mysql-<account>.alwaysdata.net`), `DATABASE_USER`, `DATABASE_NAME`, and `DATABASE_PASSWORD`. Migrations run automatically at startup.
6. **Environment Variables** (AlwaysData Environment tab):
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - `APP_URL=https://your-domain.alwaysdata.net`
   - `DATABASE_HOST=mysql-<account>.alwaysdata.net`
   - `DATABASE_USER=<mysql-username>`
   - `DATABASE_NAME=<mysql-database-name>`
   - `DATABASE_PASSWORD=<mysql-password>`
   - `SESSION_SECRET=<64-hex-random-secret>`
   - `ENCRYPTION_KEY=<64-hex-random-secret>`
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL=https://your-domain.alwaysdata.net/api/auth/google/callback`
   - `ADMIN_EMAIL=you@yourdomain.com`
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`
   - `TELEGRAM_API_ID`, `TELEGRAM_API_HASH`, `TELEGRAM_MTPROTO_TIMEOUT_MS=10000`
7. **Telegram Webhook Registration**:
   Once live over HTTPS, configure your Bot webhook URL to `https://your-domain.alwaysdata.net/api/telegram/webhook` with `secret_token` matching `TELEGRAM_WEBHOOK_SECRET`.
