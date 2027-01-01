# AFX GUARD — Resilient Multi-Bot Telegram Management Platform

AFX GUARD is a full-stack, event-driven Telegram Group & Channel Management Platform built with Node.js, Express, Telegraf.js, Drizzle ORM, PostgreSQL, React, Vite, Tailwind CSS, Firebase Auth, and Gemini AI.

## Reliability & Serverless Architecture
- **No Long-Running Process Dependency**: Uses official Telegram Bot API Webhooks (`/api/telegram/webhook` and `/api/telegram/webhook/:botRecordId`) and Vercel Serverless Function entrypoints (`api/index.ts`, `api/telegram/webhook.ts`, `api/queue/process.ts`).
- **Persist-First Durable Queue**: Every incoming Telegram update is validated via timing-safe `X-Telegram-Bot-Api-Secret-Token` check and persisted to `webhook_updates` and `moderation_jobs` in PostgreSQL **before** moderation runs.
- **Strict Idempotency**: Deduplicates incoming updates via unique `(bot_record_id, update_id)` and `idempotency_key` constraints so duplicate Telegram deliveries never double-delete or double-ban.
- **Retries, Timeout Recovery & Dead-Letter Queue**: Transient failures retry with exponential backoff (`5s → 15s → 45s → 135s`). Stale `processing` locks older than `30s` automatically recover on subsequent runs; exhausted jobs move to `dead_letter` with manual UI retry.
- **Multi-Bot Connection Wizard**: Users can connect multiple bots directly in the **Connect Bot** dashboard page. Tokens and webhook secrets are encrypted server-side using AES-256-GCM and are never exposed in frontend code, URLs, or browser storage.

## External Free-Infrastructure Limits (Important)
No free-tier hosting stack guarantees 100% uptime or sub-second instant moderation at all times:
- **Vercel Hobby**: Serverless functions have a default `10s` execution limit and Hobby Cron runs at daily cadence (`0 0 * * *`).
- **PostgreSQL Free Tiers (e.g. Supabase Free)**: Subject to connection pool limits and automatic pausing after 7 days of inactivity.
- **Telegram Bot API**: Enforces per-chat and global message/reaction rate limits (`429 Too Many Requests`).

## 8-Step Vercel + PostgreSQL Deployment Guide
1. **Push Source to GitHub**: Download the project ZIP from **Database & Backup** (or push from Termux / GitHub Mobile).
2. **Provision PostgreSQL**: Create a free PostgreSQL database (Cloud SQL or Supabase PostgreSQL) and note `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, and `SQL_DB_NAME`.
3. **Push Database Schema**: Run `npm run db:push` against your PostgreSQL instance to create all 28 tables (including `telegram_bots`, `webhook_updates`, and `moderation_jobs`).
4. **Import Repository into Vercel**: Connect your GitHub repo on Vercel; `vercel.json` automatically builds the Vite frontend and mounts `api/` serverless functions.
5. **Configure Environment Variables**: Set `SQL_HOST`, `SQL_USER`, `SQL_PASSWORD`, `SQL_DB_NAME`, `ENCRYPTION_KEY`, `APP_URL` (your HTTPS Vercel domain), `CRON_SECRET`, `TRANSLATION_PROVIDER_API_KEY`, `TRANSLATION_PROVIDER_URL` (`https://generativelanguage.googleapis.com`), and `GEMINI_API_KEY`.
6. **Deploy**: Trigger the Vercel deployment and confirm `GET /api/health` returns `{ "status": "ok", "databaseOk": true }`.
7. **Connect Your Bot**: Sign in to AFX GUARD, open **Connect Bot**, paste your `@BotFather` token, and click **Connect Bot**. AFX GUARD verifies `getMe`, calls `setWebhook`, and inspects `getWebhookInfo`.
8. **Verify & Test**: Click **Verify Connection**, send `/start` or a test message in your Telegram group, and check **Queue & DB Health** for processed jobs.

## Verification & Testing Commands
- Type-check: `npm run lint`
- Production build: `npm run build`
- Automated test suite: `npm test`
- Manual queue recovery endpoint: `POST /api/queue/process` (with `Authorization: Bearer <CRON_SECRET>` or logged-in dashboard session)
