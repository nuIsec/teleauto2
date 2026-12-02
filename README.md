# TeleBridge — Telegram Community Management Platform

Production-oriented Telegram community management SaaS platform built with Node.js, Express, Next.js, TypeScript, Tailwind CSS v4, and SQLite (Drizzle ORM).

## Architecture Overview

- **Unified Runtime (`server.ts`)**: Express 5 REST API server + security middleware + SQLite-backed background campaign worker + Next.js App Router frontend.
- **Database (`server/src/database/`)**: SQLite via `better-sqlite3` and Drizzle ORM with WAL mode, foreign keys, indexes, and automatic migrations (`DATABASE_URL`).
- **Authentication**:
  - Public users sign in via official Google OAuth 2.0 (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL`).
  - Hidden administrator access at `/login-admin` using `ADMIN_EMAIL` and single-use SHA-256 hashed magic links dispatched via SMTP, with persistent SQLite IP blocking after 4 consecutive invalid attempts.
- **Telegram Integration (`server/src/integrations/telegram.ts`)**: Official Telegram Bot API (`getChat`, `getChatMemberCount`, `getChatAdministrators`, `createChatInviteLink` with `creates_join_request`, `approveChatJoinRequest`, `declineChatJoinRequest`, and verified webhooks).
- **CSV Pipeline (`server/src/utils/csv.ts`)**: Validates numeric Telegram IDs, blocks CSV formula injection, deduplicates, and streams UTF-8 `ids.csv` directly to the browser without writing temporary files.

## Local Setup

1. Copy `.env.example` to `.env` and set required secrets (`DATABASE_URL`, `SESSION_SECRET`, `ENCRYPTION_KEY`, `GOOGLE_*`, `ADMIN_EMAIL`, `SMTP_*`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`).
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
5. **SQLite Persistence**:
   Set `DATABASE_URL=file:./data/app.db` (or an absolute path inside your AlwaysData persistent storage, e.g., `file:/home/<account>/data/app.db`). The server creates the directory automatically and runs migrations at startup.
6. **Environment Variables** (AlwaysData Environment tab):
   - `NODE_ENV=production`
   - `TRUST_PROXY=1`
   - `APP_URL=https://your-domain.alwaysdata.net`
   - `DATABASE_URL=file:./data/app.db`
   - `SESSION_SECRET=<64-hex-random-secret>`
   - `ENCRYPTION_KEY=<64-hex-random-secret>`
   - `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_CALLBACK_URL=https://your-domain.alwaysdata.net/api/auth/google/callback`
   - `ADMIN_EMAIL=you@yourdomain.com`
   - `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`
   - `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`
7. **Telegram Webhook Registration**:
   Once live over HTTPS, configure your Bot webhook URL to `https://your-domain.alwaysdata.net/api/telegram/webhook` with `secret_token` matching `TELEGRAM_WEBHOOK_SECRET`.
