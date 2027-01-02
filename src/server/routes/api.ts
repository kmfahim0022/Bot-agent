import express from 'express';
import { createRequire } from 'node:module';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const archiver = require('archiver') as (
  format: 'zip' | 'tar',
  options?: { zlib?: { level?: number } },
) => {
  on(event: 'error', listener: (err: Error) => void): void;
  pipe(dest: NodeJS.WritableStream): void;
  file(filePath: string, data: { name: string }): void;
  finalize(): Promise<void>;
};
import { z } from 'zod';
import { Telegraf } from 'telegraf';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  allowedDomains,
  analyticsEvents,
  auditLogs,
  automationJobs,
  automationLogs,
  backupRecords,
  blockedDomains,
  chatAdministrators,
  chatOwners,
  chatPolls,
  chatSettings,
  integrations,
  memberNotes,
  moderationEvents,
  moderationJobs,
  moderationRules,
  reactionSettings,
  scheduledMessages,
  securityEvents,
  telegramBots,
  telegramChats,
  translationHistory,
  translationSettings,
  userRestrictions,
  users,
  userWarnings,
} from '../../db/schema.ts';
import { isAiConfigured, runAiAssistantTask } from '../engines/aiEngine.ts';
import { buildAnalyticsCsv, getAnalyticsSummaryForChats } from '../engines/analyticsEngine.ts';
import { publishScheduledPostNow, runAutomationTick } from '../engines/automationEngine.ts';
import { evaluateMessageModeration } from '../engines/moderationEngine.ts';
import {
  enqueueTelegramUpdate,
  getQueueHealthStats,
  processPendingModerationJobs,
  retryDeadLetterJob,
} from '../engines/queueEngine.ts';
import {
  DEFAULT_GEMINI_TRANSLATION_ENDPOINT,
  GEMINI_TRANSLATION_MODEL,
  getGeminiTranslationConfig,
  getTranslationUsageStats,
  normalizeLanguageInput,
  SUPPORTED_LANGUAGES,
  translateChatText,
  TranslationError,
  verifyGeminiTranslationIntegration,
} from '../engines/translationEngine.ts';
import {
  dispatchQueuedTelegramUpdate,
  evictCachedBot,
  getBotInstance,
  getBotUsername,
  getOrCreateBotForRecord,
} from '../bot/telegramBot.ts';
import { initializeOrSyncChat, recordSecurityEvent } from '../bot/chatService.ts';
import { checkChatAccess, requireAuth, type AuthRequest } from '../middleware/auth.ts';
import { decryptText, encryptText, sha256Hex, timingSafeEqualStr } from '../utils/crypto.ts';
import { logger } from '../utils/logger.ts';
import { withExponentialBackoff } from '../utils/retry.ts';

export const apiRouter = express.Router();

// Simple sliding-window rate limiter for sensitive bot connection/verification endpoints
const botConnectAttempts = new Map<number, number[]>();
function checkBotRateLimit(userId: number, maxPerWindow = 12, windowMs = 5 * 60 * 1000): boolean {
  const now = Date.now();
  const prev = (botConnectAttempts.get(userId) || []).filter((ts) => now - ts < windowMs);
  if (prev.length >= maxPerWindow) {
    botConnectAttempts.set(userId, prev);
    return false;
  }
  prev.push(now);
  botConnectAttempts.set(userId, prev);
  return true;
}

function serializeSafeBot(row: typeof telegramBots.$inferSelect) {
  return {
    id: row.id,
    botId: row.botId,
    botUsername: row.botUsername,
    botName: row.botName,
    webhookUrl: row.webhookUrl,
    status: row.status,
    lastVerifiedAt: row.lastVerifiedAt,
    lastUpdateAt: row.lastUpdateAt,
    lastError: row.lastError,
    webhookDiagnostics: row.webhookDiagnostics,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function resolveWebhookBaseUrl(req: express.Request): string | null {
  const envUrl = (process.env['APP_URL'] || '').trim().replace(/\/$/, '');
  if (envUrl.startsWith('https://')) return envUrl;
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || '');
  const host = req.get('host');
  if (proto === 'https' && host && !host.includes('localhost')) {
    return `https://${host}`;
  }
  return null;
}

async function resolveBotByRecordId(botRecordId?: number | null): Promise<Telegraf | null> {
  if (botRecordId) {
    const rows = await db.select().from(telegramBots).where(eq(telegramBots.id, botRecordId)).limit(1);
    const row = rows[0];
    if (row && row.status !== 'disconnected') {
      const token = decryptText(row.encryptedToken);
      return getOrCreateBotForRecord(token, row.id);
    }
  }
  return getBotInstance();
}

async function getBotForChat(chatId: number): Promise<Telegraf | null> {
  const rows = await db
    .select({ botRecordId: telegramChats.botRecordId })
    .from(telegramChats)
    .where(eq(telegramChats.id, chatId))
    .limit(1);
  return resolveBotByRecordId(rows[0]?.botRecordId ?? null);
}

// Health endpoint (public, zero secrets)
apiRouter.get('/health', async (_req, res) => {
  let dbOk = true;
  try {
    await db.execute(sql`SELECT 1`);
  } catch {
    dbOk = false;
  }
  res.json({
    status: dbOk ? 'ok' : 'degraded',
    databaseOk: dbOk,
    service: 'afx-guard',
    uptimeSeconds: Math.floor(process.uptime()),
    botActive: Boolean(getBotInstance()),
    botUsername: getBotUsername(),
    aiConfigured: isAiConfigured(),
    serverless: Boolean(process.env['VERCEL']),
    timestamp: new Date().toISOString(),
  });
});

// Resilient Telegram Webhook Handler: verify secret -> persist to PostgreSQL -> enqueue -> bounded processing -> fast ack
async function handleTelegramWebhook(
  req: express.Request,
  res: express.Response,
  explicitBotRecordId: number | null,
) {
  const providedSecret = String(req.headers['x-telegram-bot-api-secret-token'] || '').trim();
  let resolvedBotRecordId: number | null = explicitBotRecordId;

  try {
    if (explicitBotRecordId !== null) {
      const botRows = await db.select().from(telegramBots).where(eq(telegramBots.id, explicitBotRecordId)).limit(1);
      const botRow = botRows[0];
      if (!botRow || botRow.status === 'disconnected') {
        res.status(404).json({ error: 'Connected bot not found or disconnected' });
        return;
      }
      const expected = decryptText(botRow.encryptedWebhookSecret);
      if (!providedSecret || !timingSafeEqualStr(providedSecret, expected)) {
        logger.warn('webhook', 'Rejected bot webhook with invalid secret token', { botRecordId: explicitBotRecordId, ip: req.ip });
        await recordSecurityEvent({
          eventType: 'webhook_rejected',
          severity: 'critical',
          description: `Rejected unauthorized webhook request for bot #${explicitBotRecordId} from ${req.ip}`,
        });
        res.status(401).json({ error: 'Invalid webhook secret' });
        return;
      }
    } else if (providedSecret) {
      const matched = await db
        .select()
        .from(telegramBots)
        .where(eq(telegramBots.webhookSecretHash, sha256Hex(providedSecret)))
        .limit(1);
      if (matched[0] && matched[0].status !== 'disconnected') {
        const expected = decryptText(matched[0].encryptedWebhookSecret);
        if (timingSafeEqualStr(providedSecret, expected)) {
          resolvedBotRecordId = matched[0].id;
        }
      }
      if (resolvedBotRecordId === null) {
        const envSecret = process.env['TELEGRAM_WEBHOOK_SECRET']?.trim();
        if (!envSecret || !timingSafeEqualStr(providedSecret, envSecret)) {
          logger.warn('webhook', 'Rejected Telegram webhook with invalid secret token', { ip: req.ip });
          await recordSecurityEvent({
            eventType: 'webhook_rejected',
            severity: 'critical',
            description: `Rejected unauthorized webhook request from ${req.ip}`,
          });
          res.status(401).json({ error: 'Invalid webhook secret' });
          return;
        }
      }
    } else {
      const envSecret = process.env['TELEGRAM_WEBHOOK_SECRET']?.trim();
      if (envSecret) {
        logger.warn('webhook', 'Rejected Telegram webhook missing secret header', { ip: req.ip });
        await recordSecurityEvent({
          eventType: 'webhook_rejected',
          severity: 'critical',
          description: `Rejected webhook request missing secret token from ${req.ip}`,
        });
        res.status(401).json({ error: 'Invalid webhook secret' });
        return;
      }
    }
  } catch (err) {
    logger.error('webhook', 'Webhook secret verification failure', { error: String(err) });
    res.status(500).json({ error: 'Webhook verification failed' });
    return;
  }

  if (!req.body || req.body['update_id'] === undefined) {
    res.status(400).json({ error: 'Invalid Telegram update payload (missing update_id)' });
    return;
  }

  try {
    const enqueued = await enqueueTelegramUpdate({
      botRecordId: resolvedBotRecordId,
      payload: req.body as Record<string, unknown>,
    });

    if (enqueued.duplicate) {
      res.status(200).json({ ok: true, duplicate: true });
      return;
    }

    // Process bounded batch inline so serverless deployments never lose work on freeze;
    // failures stay persisted in moderation_jobs for backoff retry or dead-letter recovery.
    let queueResult = { recovered: 0, processed: 0, succeeded: 0, failed: 0, deadLettered: 0 };
    try {
      queueResult = await processPendingModerationJobs(dispatchQueuedTelegramUpdate, 5);
    } catch (procErr) {
      logger.warn('webhook', 'Inline queue dispatch deferred to recovery worker', { error: String(procErr) });
    }

    res.status(200).json({
      ok: true,
      duplicate: false,
      webhookUpdateId: enqueued.webhookUpdateId,
      jobId: enqueued.jobId,
      queueResult,
    });
  } catch (err) {
    logger.error('webhook', 'Failed to persist incoming Telegram update', { error: String(err) });
    res.status(500).json({ error: 'Failed to persist webhook update' });
  }
}

apiRouter.post('/telegram/webhook', (req, res) => {
  void handleTelegramWebhook(req, res, null);
});

apiRouter.post('/telegram/webhook/:botRecordId', (req, res) => {
  const botRecordId = Number(req.params['botRecordId']);
  if (!Number.isInteger(botRecordId) || botRecordId <= 0) {
    res.status(400).json({ error: 'Invalid bot record ID' });
    return;
  }
  void handleTelegramWebhook(req, res, botRecordId);
});

// Cron (GET/POST) or manual worker endpoint for queue recovery & scheduled automations
apiRouter.all('/queue/process', async (req: AuthRequest, res, next) => {
  const cronSecret = process.env['CRON_SECRET']?.trim();
  const authHeader = String(req.headers.authorization || '');
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice('Bearer '.length).trim();
    if (cronSecret && timingSafeEqualStr(bearer, cronSecret)) {
      try {
        const queueResult = await processPendingModerationJobs(dispatchQueuedTelegramUpdate, 20);
        await runAutomationTick(getBotInstance);
        res.json({ ok: true, mode: 'cron', queueResult, timestamp: new Date().toISOString() });
        return;
      } catch (err) {
        res.status(500).json({ error: err instanceof Error ? err.message : 'Queue processing error' });
        return;
      }
    }
    res.status(401).json({ error: 'Invalid cron authorization secret' });
    return;
  }
  next();
});

// Helper: get all chat IDs accessible to user
async function getAccessibleChatIds(userId: number): Promise<number[]> {
  const [owned, admined] = await Promise.all([
    db.select({ chatId: chatOwners.chatId }).from(chatOwners).where(eq(chatOwners.userId, userId)),
    db.select({ chatId: chatAdministrators.chatId }).from(chatAdministrators).where(eq(chatAdministrators.userId, userId)),
  ]);
  const set = new Set<number>();
  for (const r of owned) set.add(r.chatId);
  for (const r of admined) set.add(r.chatId);
  return Array.from(set);
}

async function writeAudit(params: {
  chatId?: number | null;
  userId?: number | null;
  actorEmail?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  details?: Record<string, unknown>;
  ipAddress?: string;
}) {
  try {
    await db.insert(auditLogs).values({
      chatId: params.chatId ?? null,
      userId: params.userId ?? null,
      actorEmail: params.actorEmail ?? null,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId ?? null,
      details: params.details ?? {},
      ipAddress: params.ipAddress ?? null,
      expiresAt: new Date(Date.now() + 90 * 86400 * 1000),
    });
  } catch (err) {
    logger.warn('audit', 'Failed to write audit log', { error: String(err) });
  }
}

// Protect all routes below
apiRouter.use(requireAuth);

// Manual authenticated queue worker trigger
apiRouter.post('/queue/process', async (req: AuthRequest, res) => {
  try {
    const queueResult = await processPendingModerationJobs(dispatchQueuedTelegramUpdate, 20);
    await runAutomationTick(getBotInstance);
    await writeAudit({
      userId: req.dbUser!.id,
      actorEmail: req.dbUser!.email,
      action: 'manual_queue_process',
      resourceType: 'moderation_queue',
      details: queueResult,
      ipAddress: req.ip,
    });
    res.json({ ok: true, mode: 'manual', queueResult, timestamp: new Date().toISOString() });
  } catch (err) {
    res.status(500).json({ error: err instanceof Error ? err.message : 'Queue processing failed' });
  }
});

// Persistent Queue & Webhook Health Endpoint
apiRouter.get('/queue/health', async (req: AuthRequest, res) => {
  let databaseOk = true;
  const startDb = Date.now();
  try {
    await db.execute(sql`SELECT 1`);
  } catch {
    databaseOk = false;
  }
  const dbLatencyMs = Date.now() - startDb;

  const userBots = await db
    .select({ id: telegramBots.id })
    .from(telegramBots)
    .where(eq(telegramBots.userId, req.dbUser!.id));
  const botIds = userBots.map((b) => b.id);

  const queue = await getQueueHealthStats(botIds);
  res.json({
    databaseOk,
    dbLatencyMs,
    botsCount: botIds.length,
    queue,
  });
});

// Retry a failed or dead-letter moderation job
apiRouter.post('/queue/jobs/:jobId/retry', async (req: AuthRequest, res) => {
  const jobId = Number(req.params['jobId']);
  if (!Number.isInteger(jobId) || jobId <= 0) {
    res.status(400).json({ error: 'Invalid job ID' });
    return;
  }
  const userBots = await db
    .select({ id: telegramBots.id })
    .from(telegramBots)
    .where(eq(telegramBots.userId, req.dbUser!.id));
  const botIds = userBots.map((b) => b.id);

  try {
    const job = await retryDeadLetterJob(jobId, botIds);
    if (!job) {
      res.status(404).json({ error: 'Moderation job not found' });
      return;
    }
    const queueResult = await processPendingModerationJobs(dispatchQueuedTelegramUpdate, 5);
    res.json({ ok: true, job, queueResult });
  } catch (err) {
    res.status(403).json({ error: err instanceof Error ? err.message : 'Retry denied' });
  }
});

// Multi-Bot Connection Wizard Endpoints (NEVER exposes raw tokens)
apiRouter.get('/bots', async (req: AuthRequest, res) => {
  const rows = await db
    .select()
    .from(telegramBots)
    .where(eq(telegramBots.userId, req.dbUser!.id))
    .orderBy(desc(telegramBots.createdAt));

  const botIds = rows.map((r) => r.id);
  const chatCounts = new Map<number, number>();
  const pendingCounts = new Map<number, number>();

  if (botIds.length > 0) {
    const [chatsGrouped, jobsGrouped] = await Promise.all([
      db
        .select({ botRecordId: telegramChats.botRecordId, count: sql<number>`count(*)` })
        .from(telegramChats)
        .where(inArray(telegramChats.botRecordId, botIds))
        .groupBy(telegramChats.botRecordId),
      db
        .select({ botRecordId: moderationJobs.botRecordId, count: sql<number>`count(*)` })
        .from(moderationJobs)
        .where(and(inArray(moderationJobs.botRecordId, botIds), inArray(moderationJobs.status, ['pending', 'failed', 'dead_letter'])))
        .groupBy(moderationJobs.botRecordId),
    ]);
    for (const c of chatsGrouped) {
      if (c.botRecordId) chatCounts.set(c.botRecordId, Number(c.count));
    }
    for (const j of jobsGrouped) {
      if (j.botRecordId) pendingCounts.set(j.botRecordId, Number(j.count));
    }
  }

  res.json({
    bots: rows.map((row) => ({
      ...serializeSafeBot(row),
      chatCount: chatCounts.get(row.id) ?? 0,
      pendingJobsCount: pendingCounts.get(row.id) ?? 0,
    })),
  });
});

apiRouter.post('/bots/connect', async (req: AuthRequest, res) => {
  if (!checkBotRateLimit(req.dbUser!.id)) {
    res.status(429).json({ error: 'Too many connection attempts. Please wait a few minutes.' });
    return;
  }

  const schema = z.object({
    botToken: z
      .string()
      .trim()
      .regex(/^\d{5,20}:[A-Za-z0-9_-]{20,}$/, 'Invalid Telegram Bot Token format (expected 123456:ABC...)'),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Bot Token' });
    return;
  }

  const rawToken = parsed.data.botToken;
  const tempBot = new Telegraf(rawToken);

  let me: { id: number; username: string; first_name: string };
  try {
    me = await tempBot.telegram.getMe();
  } catch (err) {
    res.status(400).json({
      error: `Telegram rejected the bot token (${err instanceof Error ? err.message : 'getMe failed'}).`,
    });
    return;
  }

  const botIdStr = String(me.id);
  const existing = await db.select().from(telegramBots).where(eq(telegramBots.botId, botIdStr)).limit(1);
  if (existing[0] && existing[0].userId !== req.dbUser!.id) {
    await recordSecurityEvent({
      eventType: 'unauthorized_bot_claim',
      severity: 'critical',
      description: `User ${req.dbUser!.email} attempted to connect bot @${me.username} already owned by another account.`,
    });
    res.status(403).json({ error: 'This Telegram bot is already connected to another AFX GUARD account.' });
    return;
  }

  const webhookSecret = crypto.randomBytes(24).toString('hex');
  const encryptedToken = encryptText(rawToken);
  const encryptedWebhookSecret = encryptText(webhookSecret);
  const webhookSecretHash = sha256Hex(webhookSecret);

  const saved = existing[0]
    ? (
        await db
          .update(telegramBots)
          .set({
            botUsername: me.username,
            botName: me.first_name,
            encryptedToken,
            encryptedWebhookSecret,
            webhookSecretHash,
            status: 'connected',
            lastError: null,
            lastVerifiedAt: new Date(),
            updatedAt: new Date(),
          })
          .where(eq(telegramBots.id, existing[0].id))
          .returning()
      )[0]
    : (
        await db
          .insert(telegramBots)
          .values({
            userId: req.dbUser!.id,
            botId: botIdStr,
            botUsername: me.username,
            botName: me.first_name,
            encryptedToken,
            encryptedWebhookSecret,
            webhookSecretHash,
            status: 'connected',
            lastVerifiedAt: new Date(),
          })
          .returning()
      )[0];

  evictCachedBot(saved.id);
  getOrCreateBotForRecord(rawToken, saved.id);

  const baseUrl = resolveWebhookBaseUrl(req);
  let webhookUrl: string | null = null;
  let webhookError: string | null = null;

  if (baseUrl) {
    webhookUrl = `${baseUrl}/api/telegram/webhook/${saved.id}`;
    try {
      await tempBot.telegram.setWebhook(webhookUrl, {
        secret_token: webhookSecret,
        allowed_updates: [
          'message',
          'edited_message',
          'channel_post',
          'edited_channel_post',
          'callback_query',
          'my_chat_member',
          'chat_member',
          'chat_join_request',
        ],
      });
    } catch (err) {
      webhookError = err instanceof Error ? err.message : String(err);
    }
  } else {
    webhookError = 'HTTPS APP_URL not detected; webhook registration deferred until HTTPS deployment.';
  }

  let diagnostics: Record<string, unknown> = {};
  try {
    const info = await tempBot.telegram.getWebhookInfo();
    diagnostics = {
      url: info.url || null,
      hasCustomCertificate: info.has_custom_certificate,
      pendingUpdateCount: info.pending_update_count,
      lastErrorDate: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
      lastErrorMessage: info.last_error_message ?? null,
      maxConnections: info.max_connections ?? 40,
      ipAddress: info.ip_address ?? null,
    };
  } catch (err) {
    diagnostics = { error: err instanceof Error ? err.message : String(err) };
  }

  const finalBot = (
    await db
      .update(telegramBots)
      .set({
        webhookUrl: (diagnostics['url'] as string | null) || webhookUrl,
        lastError: webhookError,
        webhookDiagnostics: diagnostics,
        status: webhookError && baseUrl ? 'error' : 'connected',
        lastVerifiedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(telegramBots.id, saved.id))
      .returning()
  )[0];

  await writeAudit({
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: 'connect_telegram_bot',
    resourceType: 'telegram_bot',
    resourceId: String(finalBot.id),
    details: { botId: finalBot.botId, botUsername: finalBot.botUsername, webhookSet: Boolean(baseUrl && !webhookError) },
    ipAddress: req.ip,
  });

  res.status(201).json({
    bot: serializeSafeBot(finalBot),
    diagnostics,
  });
});

apiRouter.post('/bots/:botRecordId/verify', async (req: AuthRequest, res) => {
  if (!checkBotRateLimit(req.dbUser!.id, 20)) {
    res.status(429).json({ error: 'Rate limit exceeded for verification checks' });
    return;
  }
  const botRecordId = Number(req.params['botRecordId']);
  const rows = await db
    .select()
    .from(telegramBots)
    .where(and(eq(telegramBots.id, botRecordId), eq(telegramBots.userId, req.dbUser!.id)))
    .limit(1);
  const botRow = rows[0];
  if (!botRow) {
    res.status(404).json({ error: 'Connected bot not found' });
    return;
  }

  try {
    const token = decryptText(botRow.encryptedToken);
    const bot = getOrCreateBotForRecord(token, botRow.id);
    const [me, info] = await Promise.all([bot.telegram.getMe(), bot.telegram.getWebhookInfo()]);

    const diagnostics = {
      url: info.url || null,
      hasCustomCertificate: info.has_custom_certificate,
      pendingUpdateCount: info.pending_update_count,
      lastErrorDate: info.last_error_date ? new Date(info.last_error_date * 1000).toISOString() : null,
      lastErrorMessage: info.last_error_message ?? null,
      maxConnections: info.max_connections ?? 40,
      ipAddress: info.ip_address ?? null,
    };

    const updated = (
      await db
        .update(telegramBots)
        .set({
          botUsername: me.username,
          botName: me.first_name,
          webhookUrl: info.url || botRow.webhookUrl,
          webhookDiagnostics: diagnostics,
          status: info.last_error_message ? 'error' : 'connected',
          lastError: info.last_error_message ?? null,
          lastVerifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(telegramBots.id, botRow.id))
        .returning()
    )[0];

    res.json({ bot: serializeSafeBot(updated), diagnostics });
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    const updated = (
      await db
        .update(telegramBots)
        .set({
          status: 'error',
          lastError: errMsg.slice(0, 400),
          lastVerifiedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(telegramBots.id, botRow.id))
        .returning()
    )[0];
    res.status(502).json({ error: `Verification failed: ${errMsg}`, bot: serializeSafeBot(updated) });
  }
});

apiRouter.post('/bots/:botRecordId/disconnect', async (req: AuthRequest, res) => {
  const botRecordId = Number(req.params['botRecordId']);
  const rows = await db
    .select()
    .from(telegramBots)
    .where(and(eq(telegramBots.id, botRecordId), eq(telegramBots.userId, req.dbUser!.id)))
    .limit(1);
  const botRow = rows[0];
  if (!botRow) {
    res.status(404).json({ error: 'Connected bot not found' });
    return;
  }

  try {
    const token = decryptText(botRow.encryptedToken);
    const bot = new Telegraf(token);
    await bot.telegram.deleteWebhook({ drop_pending_updates: false }).catch(() => {});
  } catch {
    // ignore Telegram cleanup error on invalid/revoked tokens
  }

  evictCachedBot(botRow.id);
  const purge = Boolean(req.body?.purge);
  if (purge) {
    await db.delete(telegramBots).where(eq(telegramBots.id, botRow.id));
  } else {
    await db
      .update(telegramBots)
      .set({ status: 'disconnected', webhookUrl: null, updatedAt: new Date() })
      .where(eq(telegramBots.id, botRow.id));
  }

  await writeAudit({
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: purge ? 'purge_telegram_bot' : 'disconnect_telegram_bot',
    resourceType: 'telegram_bot',
    resourceId: String(botRow.id),
    details: { botUsername: botRow.botUsername },
    ipAddress: req.ip,
  });

  res.json({ disconnected: true, purged: purge });
});

// User Profile & Preferences
apiRouter.get('/auth/me', (req: AuthRequest, res) => {
  res.json({
    user: req.dbUser,
    capabilities: {
      botConfigured: Boolean(getBotInstance()),
      botUsername: getBotUsername(),
      aiConfigured: isAiConfigured(),
      supportedLanguages: SUPPORTED_LANGUAGES,
    },
  });
});

apiRouter.put('/auth/preferences', async (req: AuthRequest, res) => {
  const schema = z.object({
    displayName: z.string().min(1).max(80).optional(),
    preferredLanguage: z.string().min(2).max(8).optional(),
    telegramUserId: z.string().max(32).nullable().optional(),
    telegramUsername: z.string().max(64).nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid preferences' });
    return;
  }

  const updated = await db
    .update(users)
    .set({
      ...(parsed.data.displayName !== undefined ? { displayName: parsed.data.displayName } : {}),
      ...(parsed.data.preferredLanguage !== undefined ? { preferredLanguage: parsed.data.preferredLanguage } : {}),
      ...(parsed.data.telegramUserId !== undefined ? { telegramUserId: parsed.data.telegramUserId } : {}),
      ...(parsed.data.telegramUsername !== undefined ? { telegramUsername: parsed.data.telegramUsername } : {}),
      updatedAt: new Date(),
    })
    .where(eq(users.id, req.dbUser!.id))
    .returning();

  await writeAudit({
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: 'update_user_preferences',
    resourceType: 'user',
    resourceId: String(req.dbUser!.id),
    ipAddress: req.ip,
  });

  res.json({ user: updated[0] });
});

// Overview Dashboard KPIs (supports optional ?botRecordId filter)
apiRouter.get('/overview', async (req: AuthRequest, res) => {
  try {
    const botRecordIdParam = req.query['botRecordId'] ? Number(req.query['botRecordId']) : null;
    const accessibleChatIds = await getAccessibleChatIds(req.dbUser!.id);
    const userBots = await db.select({ id: telegramBots.id }).from(telegramBots).where(eq(telegramBots.userId, req.dbUser!.id));
    const userBotIds = userBots.map((b) => b.id);
    const queueStats = await getQueueHealthStats(botRecordIdParam ? [botRecordIdParam] : userBotIds);

    if (accessibleChatIds.length === 0) {
      res.json({
        kpis: {
          activeGroups: 0,
          activeChannels: 0,
          protectedMembers: 0,
          moderationEvents: 0,
          translationRequests: 0,
          activeAutomations: 0,
          connectedBots: userBotIds.length,
          pendingJobs: queueStats.counts.pending + queueStats.counts.failed,
        },
        recentEvents: [],
        recentSecurity: [],
        botUsername: getBotUsername(),
        botActive: Boolean(getBotInstance()) || userBotIds.length > 0,
      });
      return;
    }

    const allChats = await db.select().from(telegramChats).where(inArray(telegramChats.id, accessibleChatIds));
    const chats = botRecordIdParam ? allChats.filter((c) => c.botRecordId === botRecordIdParam) : allChats;
    const chatIds = chats.map((c) => c.id);

    if (chatIds.length === 0) {
      res.json({
        kpis: {
          activeGroups: 0,
          activeChannels: 0,
          protectedMembers: 0,
          moderationEvents: 0,
          translationRequests: 0,
          activeAutomations: 0,
          connectedBots: userBotIds.length,
          pendingJobs: queueStats.counts.pending + queueStats.counts.failed,
        },
        recentEvents: [],
        recentSecurity: [],
        botUsername: getBotUsername(),
        botActive: Boolean(getBotInstance()) || userBotIds.length > 0,
      });
      return;
    }

    const [modCountRows, transCountRows, autoCountRows, recentEvents, recentSecurity] = await Promise.all([
      db.select({ count: sql<number>`count(*)` }).from(moderationEvents).where(inArray(moderationEvents.chatId, chatIds)),
      db.select({ count: sql<number>`count(*)` }).from(translationHistory).where(inArray(translationHistory.chatId, chatIds)),
      db
        .select({ count: sql<number>`count(*)` })
        .from(automationJobs)
        .where(and(inArray(automationJobs.chatId, chatIds), eq(automationJobs.enabled, true))),
      db
        .select()
        .from(moderationEvents)
        .where(inArray(moderationEvents.chatId, chatIds))
        .orderBy(desc(moderationEvents.createdAt))
        .limit(8),
      db
        .select()
        .from(securityEvents)
        .where(inArray(securityEvents.chatId, chatIds))
        .orderBy(desc(securityEvents.createdAt))
        .limit(6),
    ]);

    const activeGroups = chats.filter((c) => c.status !== 'disconnected' && (c.chatType === 'group' || c.chatType === 'supergroup')).length;
    const activeChannels = chats.filter((c) => c.status !== 'disconnected' && c.chatType === 'channel').length;
    const protectedMembers = chats.reduce((acc, c) => acc + (c.memberCount ?? 0), 0);

    res.json({
      kpis: {
        activeGroups,
        activeChannels,
        protectedMembers,
        moderationEvents: Number(modCountRows[0]?.count ?? 0),
        translationRequests: Number(transCountRows[0]?.count ?? 0),
        activeAutomations: Number(autoCountRows[0]?.count ?? 0),
        connectedBots: userBotIds.length,
        pendingJobs: queueStats.counts.pending + queueStats.counts.failed,
      },
      recentEvents,
      recentSecurity,
      botUsername: getBotUsername(),
      botActive: Boolean(getBotInstance()) || userBotIds.length > 0,
    });
  } catch (err) {
    logger.error('api', 'Overview query failed', { error: String(err) });
    res.status(500).json({ error: 'Failed to load dashboard overview' });
  }
});

// List accessible chats (groups/channels) with optional botRecordId workspace filter
apiRouter.get('/chats', async (req: AuthRequest, res) => {
  const typeFilter = String(req.query['type'] || '');
  const botRecordIdParam = req.query['botRecordId'] ? Number(req.query['botRecordId']) : null;
  const search = String(req.query['q'] || '').toLowerCase().trim();
  const chatIds = await getAccessibleChatIds(req.dbUser!.id);
  if (chatIds.length === 0) {
    res.json({ chats: [] });
    return;
  }

  const rows = await db
    .select()
    .from(telegramChats)
    .where(inArray(telegramChats.id, chatIds))
    .orderBy(desc(telegramChats.updatedAt));

  const ownerLinks = await db
    .select({ chatId: chatOwners.chatId })
    .from(chatOwners)
    .where(eq(chatOwners.userId, req.dbUser!.id));
  const ownedSet = new Set(ownerLinks.map((o) => o.chatId));

  const filtered = rows
    .filter((c) => (!botRecordIdParam ? true : c.botRecordId === botRecordIdParam))
    .filter((c) => {
      if (typeFilter === 'group') return c.chatType === 'group' || c.chatType === 'supergroup';
      if (typeFilter === 'channel') return c.chatType === 'channel';
      return true;
    })
    .filter((c) => !search || c.title.toLowerCase().includes(search) || c.telegramChatId.includes(search) || (c.username || '').toLowerCase().includes(search))
    .map((c) => ({ ...c, isOwner: ownedSet.has(c.id) }));

  res.json({ chats: filtered });
});

// Register / Link a Telegram group or channel
apiRouter.post('/chats/register', async (req: AuthRequest, res) => {
  const schema = z.object({
    telegramChatId: z.string().min(2).max(64),
    title: z.string().min(1).max(160).optional(),
    chatType: z.enum(['group', 'supergroup', 'channel']).optional(),
    botRecordId: z.number().int().positive().nullable().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid chat details' });
    return;
  }

  let selectedBotRecordId: number | null = parsed.data.botRecordId ?? null;
  if (selectedBotRecordId) {
    const ownedBot = await db
      .select()
      .from(telegramBots)
      .where(and(eq(telegramBots.id, selectedBotRecordId), eq(telegramBots.userId, req.dbUser!.id)))
      .limit(1);
    if (!ownedBot[0]) {
      res.status(403).json({ error: 'Selected connected bot does not belong to your account.' });
      return;
    }
  } else {
    const firstBot = await db
      .select({ id: telegramBots.id })
      .from(telegramBots)
      .where(and(eq(telegramBots.userId, req.dbUser!.id), eq(telegramBots.status, 'connected')))
      .limit(1);
    if (firstBot[0]) selectedBotRecordId = firstBot[0].id;
  }

  let tgId = parsed.data.telegramChatId.trim();
  let title = parsed.data.title?.trim() || `Chat ${tgId}`;
  let chatType = parsed.data.chatType || 'supergroup';
  let username: string | null = null;
  let memberCount: number | null = null;
  let botStatus = 'member';
  let botPermissions: Record<string, boolean> = {};

  const bot = await resolveBotByRecordId(selectedBotRecordId);
  if (bot) {
    try {
      const chatInfo = await bot.telegram.getChat(tgId);
      tgId = String(chatInfo.id);
      if ('title' in chatInfo && chatInfo.title) title = chatInfo.title;
      if ('username' in chatInfo && chatInfo.username) username = chatInfo.username;
      chatType = chatInfo.type === 'channel' ? 'channel' : chatInfo.type === 'group' ? 'group' : 'supergroup';
      memberCount = await bot.telegram.getChatMembersCount(chatInfo.id).catch(() => null);
      const me = await bot.telegram.getMe();
      const bm = await bot.telegram.getChatMember(chatInfo.id, me.id).catch(() => null);
      if (bm) {
        botStatus = bm.status;
        if (bm.status === 'administrator') {
          const rec = bm as unknown as Record<string, unknown>;
          botPermissions = {
            can_delete_messages: Boolean(rec['can_delete_messages']),
            can_restrict_members: Boolean(rec['can_restrict_members']),
            can_pin_messages: Boolean(rec['can_pin_messages']),
            can_post_messages: Boolean(rec['can_post_messages']),
            can_invite_users: Boolean(rec['can_invite_users']),
          };
        }
      }
    } catch (err) {
      logger.warn('api', 'Live Telegram lookup skipped during registration', { error: String(err) });
    }
  }

  // Prevent hijacking already-owned chats by another user
  const existing = await db
    .select()
    .from(telegramChats)
    .where(eq(telegramChats.telegramChatId, tgId))
    .limit(1);

  if (existing.length > 0) {
    const owners = await db.select().from(chatOwners).where(eq(chatOwners.chatId, existing[0].id));
    if (owners.length > 0 && !owners.some((o) => o.userId === req.dbUser!.id)) {
      await recordSecurityEvent({
        chatId: existing[0].id,
        eventType: 'unauthorized_config_attempt',
        severity: 'critical',
        description: `User ${req.dbUser!.email} attempted to register chat already owned by another account.`,
      });
      res.status(403).json({ error: 'This Telegram chat is already owned by another AFX GUARD account.' });
      return;
    }
  }

  const chat = await initializeOrSyncChat({
    botRecordId: selectedBotRecordId,
    telegramChatId: tgId,
    title,
    username,
    chatType,
    botStatus,
    botPermissions,
    memberCount,
    ownerUserId: req.dbUser!.id,
    ownerTelegramUserId: req.dbUser!.telegramUserId ?? undefined,
    ownerTelegramUsername: req.dbUser!.telegramUsername ?? undefined,
  });

  await writeAudit({
    chatId: chat.id,
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: 'register_chat',
    resourceType: 'telegram_chat',
    resourceId: String(chat.id),
    details: { telegramChatId: tgId, chatType, botRecordId: selectedBotRecordId },
    ipAddress: req.ip,
  });

  res.status(201).json({ chat });
});

// Get full per-chat bundle
apiRouter.get('/chats/:chatId', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  if (!Number.isFinite(chatId)) {
    res.status(400).json({ error: 'Invalid chat ID' });
    return;
  }
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied for this chat' });
    return;
  }

  const [chatRows, settingsRows, rulesRows, transRows, reactRows] = await Promise.all([
    db.select().from(telegramChats).where(eq(telegramChats.id, chatId)).limit(1),
    db.select().from(chatSettings).where(eq(chatSettings.chatId, chatId)).limit(1),
    db.select().from(moderationRules).where(eq(moderationRules.chatId, chatId)).limit(1),
    db.select().from(translationSettings).where(eq(translationSettings.chatId, chatId)).limit(1),
    db.select().from(reactionSettings).where(eq(reactionSettings.chatId, chatId)).limit(1),
  ]);

  if (chatRows.length === 0) {
    res.status(404).json({ error: 'Chat not found' });
    return;
  }

  const settings = settingsRows[0]
    ? { ...settingsRows[0], encryptedSecrets: undefined }
    : null;

  res.json({
    chat: chatRows[0],
    access,
    settings,
    moderationRules: rulesRows[0] ?? null,
    translationSettings: transRows[0] ?? null,
    reactionSettings: reactRows[0] ?? null,
  });
});

// Sync chat permissions & member count from Telegram API
apiRouter.post('/chats/:chatId/sync', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const chatRows = await db.select().from(telegramChats).where(eq(telegramChats.id, chatId)).limit(1);
  const chat = chatRows[0];
  if (!chat) {
    res.status(404).json({ error: 'Chat not found' });
    return;
  }

  const bot = await getBotForChat(chatId);
  if (!bot) {
    res.status(400).json({ error: 'Connect a Telegram Bot in Connect Bot or set TELEGRAM_BOT_TOKEN in server env.' });
    return;
  }

  try {
    const tgInfo = await bot.telegram.getChat(chat.telegramChatId);
    const memberCount = await bot.telegram.getChatMembersCount(chat.telegramChatId).catch(() => chat.memberCount);
    const me = await bot.telegram.getMe();
    const bm = await bot.telegram.getChatMember(chat.telegramChatId, me.id);
    const rec = bm as unknown as Record<string, unknown>;
    const botPermissions: Record<string, boolean> =
      bm.status === 'administrator'
        ? {
            can_delete_messages: Boolean(rec['can_delete_messages']),
            can_restrict_members: Boolean(rec['can_restrict_members']),
            can_pin_messages: Boolean(rec['can_pin_messages']),
            can_post_messages: Boolean(rec['can_post_messages']),
            can_invite_users: Boolean(rec['can_invite_users']),
            can_promote_members: Boolean(rec['can_promote_members']),
          }
        : {};

    const updated = await db
      .update(telegramChats)
      .set({
        title: 'title' in tgInfo && tgInfo.title ? tgInfo.title : chat.title,
        username: 'username' in tgInfo ? tgInfo.username ?? null : chat.username,
        memberCount,
        botStatus: bm.status,
        botPermissions,
        lastSyncedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(telegramChats.id, chatId))
      .returning();

    res.json({ chat: updated[0] });
  } catch (err) {
    res.status(502).json({ error: `Telegram sync error: ${err instanceof Error ? err.message : String(err)}` });
  }
});

// Update chat settings (enforces owner-only restriction on sensitive fields!)
apiRouter.patch('/chats/:chatId/settings', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Permission denied' });
    return;
  }

  const schema = z.object({
    welcomeEnabled: z.boolean().optional(),
    welcomeMessage: z.string().max(2000).optional(),
    welcomeButtons: z.array(z.object({ text: z.string().min(1).max(60), url: z.string().url() })).max(6).optional(),
    goodbyeEnabled: z.boolean().optional(),
    goodbyeMessage: z.string().max(1000).optional(),
    captchaEnabled: z.boolean().optional(),
    captchaType: z.enum(['button', 'math']).optional(),
    joinRequestAutoApprove: z.boolean().optional(),
    newMemberRestrictMinutes: z.number().int().min(0).max(10080).optional(),
    rulesText: z.string().max(4000).optional(),
    emergencyLockdown: z.boolean().optional(),
    dataRetentionDays: z.number().int().min(1).max(365).optional(),
    aiEnabled: z.boolean().optional(),
    aiHumanApprovalRequired: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid settings' });
    return;
  }

  // Owner-only protection for sensitive settings
  const touchesOwnerOnly =
    parsed.data.emergencyLockdown !== undefined ||
    parsed.data.dataRetentionDays !== undefined ||
    parsed.data.aiEnabled !== undefined ||
    parsed.data.aiHumanApprovalRequired !== undefined;

  if (touchesOwnerOnly && !access.isOwner) {
    await recordSecurityEvent({
      chatId,
      eventType: 'unauthorized_config_attempt',
      severity: 'warning',
      description: `Non-owner (${req.dbUser!.email}) attempted to modify owner-only settings.`,
    });
    res.status(403).json({ error: 'Owner authorization required for sensitive security, AI, or retention settings.' });
    return;
  }

  const updated = await db
    .update(chatSettings)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(chatSettings.chatId, chatId))
    .returning();

  if (parsed.data.emergencyLockdown !== undefined) {
    await db
      .update(telegramChats)
      .set({ status: parsed.data.emergencyLockdown ? 'lockdown' : 'active', updatedAt: new Date() })
      .where(eq(telegramChats.id, chatId));

    await recordSecurityEvent({
      chatId,
      eventType: 'lockdown_toggled',
      severity: parsed.data.emergencyLockdown ? 'critical' : 'info',
      description: `Emergency lockdown ${parsed.data.emergencyLockdown ? 'ACTIVATED' : 'DEACTIVATED'} by ${req.dbUser!.email}.`,
    });
  }

  await writeAudit({
    chatId,
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: 'update_chat_settings',
    resourceType: 'chat_settings',
    resourceId: String(chatId),
    details: parsed.data,
    ipAddress: req.ip,
  });

  res.json({ settings: updated[0] });
});

// Disconnect or delete chat data (owner-only)
apiRouter.post('/chats/:chatId/disconnect', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'owner_only');
  if (!access.allowed) {
    res.status(403).json({ error: 'Only the chat owner can disconnect or purge chat data.' });
    return;
  }
  const purge = Boolean(req.body?.purge);
  if (purge) {
    await db.delete(telegramChats).where(eq(telegramChats.id, chatId));
    res.json({ disconnected: true, purged: true });
    return;
  }
  await db
    .update(telegramChats)
    .set({ status: 'disconnected', updatedAt: new Date() })
    .where(eq(telegramChats.id, chatId));
  await writeAudit({
    chatId,
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: 'disconnect_chat',
    resourceType: 'telegram_chat',
    resourceId: String(chatId),
    ipAddress: req.ip,
  });
  res.json({ disconnected: true, purged: false });
});

// Member Notes & Polls
apiRouter.get('/chats/:chatId/notes', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canViewLogs');
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const notes = await db
    .select()
    .from(memberNotes)
    .where(eq(memberNotes.chatId, chatId))
    .orderBy(desc(memberNotes.createdAt))
    .limit(100);
  res.json({ notes });
});

apiRouter.post('/chats/:chatId/notes', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const schema = z.object({
    telegramUserId: z.string().min(1).max(32),
    telegramUsername: z.string().max(64).optional(),
    note: z.string().min(1).max(1000),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid member note' });
    return;
  }
  const inserted = await db
    .insert(memberNotes)
    .values({
      chatId,
      telegramUserId: parsed.data.telegramUserId,
      telegramUsername: parsed.data.telegramUsername ?? null,
      note: parsed.data.note,
      authorUserId: req.dbUser!.id,
    })
    .returning();
  res.status(201).json({ note: inserted[0] });
});

apiRouter.get('/chats/:chatId/polls', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const polls = await db.select().from(chatPolls).where(eq(chatPolls.chatId, chatId)).orderBy(desc(chatPolls.createdAt));
  res.json({ polls });
});

apiRouter.post('/chats/:chatId/polls', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canPublish');
  if (!access.allowed && !access.isOwner) {
    res.status(403).json({ error: 'Publish permission required' });
    return;
  }
  const schema = z.object({
    question: z.string().min(1).max(300),
    options: z.array(z.string().min(1).max(100)).min(2).max(10),
    pollType: z.enum(['regular', 'quiz']).default('regular'),
    correctOptionId: z.number().int().min(0).max(9).optional(),
    isAnonymous: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid poll' });
    return;
  }

  const chatRows = await db.select().from(telegramChats).where(eq(telegramChats.id, chatId)).limit(1);
  if (chatRows.length === 0) {
    res.status(404).json({ error: 'Chat not found' });
    return;
  }

  let tgMsgId: string | null = null;
  let tgPollId: string | null = null;
  const bot = await getBotForChat(chatId);
  if (bot) {
    try {
      const sent =
        parsed.data.pollType === 'quiz'
          ? await bot.telegram.sendQuiz(chatRows[0].telegramChatId, parsed.data.question, parsed.data.options, {
              is_anonymous: parsed.data.isAnonymous,
              correct_option_id: parsed.data.correctOptionId ?? 0,
            })
          : await bot.telegram.sendPoll(chatRows[0].telegramChatId, parsed.data.question, parsed.data.options, {
              is_anonymous: parsed.data.isAnonymous,
            });
      tgMsgId = String(sent.message_id);
      tgPollId = sent.poll.id;
    } catch (err) {
      res.status(502).json({ error: `Telegram sendPoll error: ${err instanceof Error ? err.message : String(err)}` });
      return;
    }
  }

  const inserted = await db
    .insert(chatPolls)
    .values({
      chatId,
      question: parsed.data.question,
      options: parsed.data.options,
      pollType: parsed.data.pollType,
      correctOptionId: parsed.data.correctOptionId ?? null,
      isAnonymous: parsed.data.isAnonymous,
      telegramMessageId: tgMsgId,
      telegramPollId: tgPollId,
      createdByUserId: req.dbUser!.id,
    })
    .returning();

  res.status(201).json({ poll: inserted[0], dispatchedToTelegram: Boolean(bot) });
});

// Moderation endpoints
apiRouter.get('/chats/:chatId/moderation', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canViewLogs');
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }

  const [rules, blocked, allowed, events, warnings, restrictions] = await Promise.all([
    db.select().from(moderationRules).where(eq(moderationRules.chatId, chatId)).limit(1),
    db.select().from(blockedDomains).where(eq(blockedDomains.chatId, chatId)),
    db.select().from(allowedDomains).where(eq(allowedDomains.chatId, chatId)),
    db
      .select()
      .from(moderationEvents)
      .where(eq(moderationEvents.chatId, chatId))
      .orderBy(desc(moderationEvents.createdAt))
      .limit(100),
    db
      .select()
      .from(userWarnings)
      .where(and(eq(userWarnings.chatId, chatId), eq(userWarnings.active, true)))
      .orderBy(desc(userWarnings.createdAt)),
    db
      .select()
      .from(userRestrictions)
      .where(and(eq(userRestrictions.chatId, chatId), eq(userRestrictions.active, true)))
      .orderBy(desc(userRestrictions.createdAt)),
  ]);

  res.json({
    rules: rules[0] ?? null,
    blockedDomains: blocked,
    allowedDomains: allowed,
    events,
    warnings,
    restrictions,
  });
});

apiRouter.put('/chats/:chatId/moderation/rules', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Moderation permission required' });
    return;
  }

  const schema = z.object({
    antiSpamEnabled: z.boolean().optional(),
    repeatThreshold: z.number().int().min(2).max(20).optional(),
    duplicateWindowSec: z.number().int().min(10).max(3600).optional(),
    floodMaxMessages: z.number().int().min(2).max(50).optional(),
    floodWindowSec: z.number().int().min(3).max(300).optional(),
    linkProtectionEnabled: z.boolean().optional(),
    allowAdminLinks: z.boolean().optional(),
    blockShorteners: z.boolean().optional(),
    blockForwardedLinks: z.boolean().optional(),
    blockedWords: z.array(z.string().max(64)).max(500).optional(),
    allowedWords: z.array(z.string().max(64)).max(500).optional(),
    violenceFilterEnabled: z.boolean().optional(),
    violenceSensitivity: z.enum(['low', 'medium', 'high']).optional(),
    requireHumanReviewForViolence: z.boolean().optional(),
    warnThresholdForMute: z.number().int().min(1).max(20).optional(),
    muteDurationMinutes: z.number().int().min(1).max(43200).optional(),
    warnThresholdForBan: z.number().int().min(2).max(30).optional(),
    banDurationMinutes: z.number().int().min(5).max(525600).optional(),
    preserveEvidence: z.boolean().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid moderation rules' });
    return;
  }

  const updated = await db
    .update(moderationRules)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(moderationRules.chatId, chatId))
    .returning();

  await writeAudit({
    chatId,
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: 'update_moderation_rules',
    resourceType: 'moderation_rules',
    resourceId: String(chatId),
    details: parsed.data,
    ipAddress: req.ip,
  });

  res.json({ rules: updated[0] });
});

apiRouter.post('/chats/:chatId/moderation/domains', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Moderation permission required' });
    return;
  }
  const schema = z.object({
    listType: z.enum(['blocked', 'allowed']),
    domain: z.string().min(3).max(120),
    note: z.string().max(200).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid domain entry' });
    return;
  }
  const cleanDomain = parsed.data.domain.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];

  if (parsed.data.listType === 'blocked') {
    const row = await db
      .insert(blockedDomains)
      .values({ chatId, domain: cleanDomain, reason: parsed.data.note || 'Blocked domain', addedByUserId: req.dbUser!.id })
      .onConflictDoNothing()
      .returning();
    res.status(201).json({ domain: row[0] ?? { domain: cleanDomain } });
    return;
  }

  const row = await db
    .insert(allowedDomains)
    .values({ chatId, domain: cleanDomain, note: parsed.data.note || 'Approved domain', addedByUserId: req.dbUser!.id })
    .onConflictDoNothing()
    .returning();
  res.status(201).json({ domain: row[0] ?? { domain: cleanDomain } });
});

apiRouter.delete('/chats/:chatId/moderation/domains/:listType/:domainId', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const domainId = Number(req.params['domainId']);
  const listType = req.params['listType'];
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  if (listType === 'blocked') {
    await db.delete(blockedDomains).where(and(eq(blockedDomains.id, domainId), eq(blockedDomains.chatId, chatId)));
  } else {
    await db.delete(allowedDomains).where(and(eq(allowedDomains.id, domainId), eq(allowedDomains.chatId, chatId)));
  }
  res.json({ deleted: true });
});

apiRouter.post('/chats/:chatId/moderation/events/:eventId/review', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const eventId = Number(req.params['eventId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Moderation permission required' });
    return;
  }
  const decision = req.body?.decision === 'dismissed' ? 'dismissed' : 'approved';
  const updated = await db
    .update(moderationEvents)
    .set({ reviewStatus: decision, moderatorUserId: req.dbUser!.id })
    .where(and(eq(moderationEvents.id, eventId), eq(moderationEvents.chatId, chatId)))
    .returning();

  await writeAudit({
    chatId,
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: `moderation_review_${decision}`,
    resourceType: 'moderation_event',
    resourceId: String(eventId),
    ipAddress: req.ip,
  });
  res.json({ event: updated[0] });
});

apiRouter.post('/chats/:chatId/moderation/events/bulk-review', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Moderation permission required' });
    return;
  }
  const schema = z.object({
    eventIds: z.array(z.number().int().positive()).min(1).max(100),
    decision: z.enum(['approved', 'dismissed']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Select one or more moderation events to review' });
    return;
  }

  const updated = await db
    .update(moderationEvents)
    .set({ reviewStatus: parsed.data.decision, moderatorUserId: req.dbUser!.id })
    .where(and(eq(moderationEvents.chatId, chatId), inArray(moderationEvents.id, parsed.data.eventIds)))
    .returning();

  await writeAudit({
    chatId,
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: `moderation_bulk_review_${parsed.data.decision}`,
    resourceType: 'moderation_event',
    resourceId: parsed.data.eventIds.join(','),
    details: { count: updated.length, decision: parsed.data.decision },
    ipAddress: req.ip,
  });

  res.json({ updatedCount: updated.length, decision: parsed.data.decision, events: updated });
});

apiRouter.post('/chats/:chatId/moderation/restrictions/:restrictionId/resolve', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const restrictionId = Number(req.params['restrictionId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Moderation permission required' });
    return;
  }
  const schema = z.object({
    decision: z.enum(['lift', 'approve_appeal', 'reject_appeal']),
    reason: z.string().max(300).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid restriction resolution payload' });
    return;
  }

  const rows = await db
    .select()
    .from(userRestrictions)
    .where(and(eq(userRestrictions.id, restrictionId), eq(userRestrictions.chatId, chatId)))
    .limit(1);

  const restriction = rows[0];
  if (!restriction) {
    res.status(404).json({ error: 'Restriction record not found' });
    return;
  }

  const chatRows = await db.select().from(telegramChats).where(eq(telegramChats.id, chatId)).limit(1);
  const chat = chatRows[0];
  let telegramSynced = false;

  if (parsed.data.decision !== 'reject_appeal' && chat) {
    const bot = await getBotForChat(chatId);
    const uidNum = Number(restriction.telegramUserId);
    if (bot && Number.isFinite(uidNum)) {
      try {
        if (restriction.restrictionType === 'ban') {
          await bot.telegram.unbanChatMember(chat.telegramChatId, uidNum, { only_if_banned: true });
        } else {
          await bot.telegram.restrictChatMember(chat.telegramChatId, uidNum, {
            permissions: {
              can_send_messages: true,
              can_send_audios: true,
              can_send_documents: true,
              can_send_photos: true,
              can_send_videos: true,
              can_send_other_messages: true,
            },
          });
        }
        telegramSynced = true;
      } catch (err) {
        logger.warn('moderation', 'Failed to lift restriction in Telegram API', {
          chatId,
          restrictionId,
          error: String(err),
        });
      }
    }
  }

  const isLifted = parsed.data.decision !== 'reject_appeal';
  const nextAppealStatus =
    parsed.data.decision === 'approve_appeal'
      ? 'approved'
      : parsed.data.decision === 'reject_appeal'
        ? 'rejected'
        : restriction.appealStatus;

  const updatedRows = await db
    .update(userRestrictions)
    .set({
      active: !isLifted,
      liftedAt: isLifted ? new Date() : null,
      appealStatus: nextAppealStatus,
    })
    .where(and(eq(userRestrictions.id, restrictionId), eq(userRestrictions.chatId, chatId)))
    .returning();

  if (isLifted) {
    await db.insert(moderationEvents).values({
      chatId,
      telegramUserId: restriction.telegramUserId,
      telegramUsername: restriction.telegramUsername,
      action: restriction.restrictionType === 'ban' ? 'unban' : 'unmute',
      reason:
        parsed.data.reason ||
        (parsed.data.decision === 'approve_appeal' ? 'User appeal approved by moderator' : 'Restriction lifted by moderator'),
      category: 'appeal_review',
      severity: 'low',
      moderatorUserId: req.dbUser!.id,
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });
  }

  await writeAudit({
    chatId,
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: `restriction_${parsed.data.decision}`,
    resourceType: 'user_restriction',
    resourceId: String(restrictionId),
    details: {
      telegramUserId: restriction.telegramUserId,
      restrictionType: restriction.restrictionType,
      telegramSynced,
    },
    ipAddress: req.ip,
  });

  res.json({ restriction: updatedRows[0], telegramSynced });
});

apiRouter.post('/chats/:chatId/moderation/actions', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageModeration');
  if (!access.allowed) {
    res.status(403).json({ error: 'Moderation permission required' });
    return;
  }
  const schema = z.object({
    telegramUserId: z.string().min(1).max(32),
    telegramUsername: z.string().max(64).optional(),
    action: z.enum(['warn', 'mute', 'unmute', 'ban', 'unban']),
    durationMinutes: z.number().int().min(1).max(525600).optional(),
    isPermanent: z.boolean().optional(),
    reason: z.string().min(1).max(500),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid moderation action' });
    return;
  }

  const chatRows = await db.select().from(telegramChats).where(eq(telegramChats.id, chatId)).limit(1);
  const chat = chatRows[0];
  if (!chat) {
    res.status(404).json({ error: 'Chat not found' });
    return;
  }

  // Never allow restricting a chat owner
  const ownerCheck = await db
    .select()
    .from(chatOwners)
    .where(and(eq(chatOwners.chatId, chatId), eq(chatOwners.telegramUserId, parsed.data.telegramUserId)))
    .limit(1);
  if (ownerCheck.length > 0) {
    res.status(403).json({ error: 'Security rule: Chat owner cannot be warned, muted, or banned.' });
    return;
  }

  const bot = await getBotForChat(chatId);
  let telegramSynced = false;
  if (bot) {
    const uidNum = Number(parsed.data.telegramUserId);
    if (Number.isFinite(uidNum)) {
      try {
        if (parsed.data.action === 'mute') {
          const untilDate = parsed.data.isPermanent
            ? undefined
            : Math.floor(Date.now() / 1000) + (parsed.data.durationMinutes ?? 60) * 60;
          await bot.telegram.restrictChatMember(chat.telegramChatId, uidNum, {
            until_date: untilDate,
            permissions: { can_send_messages: false },
          });
          telegramSynced = true;
        } else if (parsed.data.action === 'unmute') {
          await bot.telegram.restrictChatMember(chat.telegramChatId, uidNum, {
            permissions: {
              can_send_messages: true,
              can_send_audios: true,
              can_send_documents: true,
              can_send_photos: true,
              can_send_videos: true,
              can_send_other_messages: true,
            },
          });
          telegramSynced = true;
        } else if (parsed.data.action === 'ban') {
          const untilDate = parsed.data.isPermanent
            ? undefined
            : Math.floor(Date.now() / 1000) + (parsed.data.durationMinutes ?? 1440) * 60;
          await bot.telegram.banChatMember(chat.telegramChatId, uidNum, untilDate);
          telegramSynced = true;
        } else if (parsed.data.action === 'unban') {
          await bot.telegram.unbanChatMember(chat.telegramChatId, uidNum, { only_if_banned: true });
          telegramSynced = true;
        }
      } catch (err) {
        logger.warn('moderation', 'Telegram action failed', { error: String(err) });
      }
    }
  }

  if (parsed.data.action === 'warn') {
    await db.insert(userWarnings).values({
      chatId,
      telegramUserId: parsed.data.telegramUserId,
      telegramUsername: parsed.data.telegramUsername ?? null,
      reason: parsed.data.reason,
      issuedBy: req.dbUser!.email,
    });
  } else if (parsed.data.action === 'mute' || parsed.data.action === 'ban') {
    const expiresAt = parsed.data.isPermanent
      ? null
      : new Date(Date.now() + (parsed.data.durationMinutes ?? 60) * 60000);
    await db.insert(userRestrictions).values({
      chatId,
      telegramUserId: parsed.data.telegramUserId,
      telegramUsername: parsed.data.telegramUsername ?? null,
      restrictionType: parsed.data.action,
      reason: parsed.data.reason,
      isPermanent: Boolean(parsed.data.isPermanent),
      expiresAt,
      active: true,
    });
  } else if (parsed.data.action === 'unmute' || parsed.data.action === 'unban') {
    await db
      .update(userRestrictions)
      .set({ active: false, liftedAt: new Date() })
      .where(
        and(
          eq(userRestrictions.chatId, chatId),
          eq(userRestrictions.telegramUserId, parsed.data.telegramUserId),
          eq(userRestrictions.active, true),
        ),
      );
  }

  const evt = await db
    .insert(moderationEvents)
    .values({
      chatId,
      telegramUserId: parsed.data.telegramUserId,
      telegramUsername: parsed.data.telegramUsername ?? null,
      action: parsed.data.action,
      reason: parsed.data.reason,
      category: 'manual',
      severity: parsed.data.action === 'ban' ? 'high' : 'medium',
      moderatorUserId: req.dbUser!.id,
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    })
    .returning();

  await writeAudit({
    chatId,
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: `manual_${parsed.data.action}`,
    resourceType: 'telegram_user',
    resourceId: parsed.data.telegramUserId,
    details: { reason: parsed.data.reason, telegramSynced },
    ipAddress: req.ip,
  });

  res.status(201).json({ event: evt[0], telegramSynced });
});

apiRouter.post('/chats/:chatId/moderation/test', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const text = String(req.body?.text || '');
  const isForwarded = Boolean(req.body?.isForwarded);
  const isAdmin = Boolean(req.body?.isAdmin);

  const [rulesRows, blockedRows, allowedRows] = await Promise.all([
    db.select().from(moderationRules).where(eq(moderationRules.chatId, chatId)).limit(1),
    db.select({ domain: blockedDomains.domain }).from(blockedDomains).where(eq(blockedDomains.chatId, chatId)),
    db.select({ domain: allowedDomains.domain }).from(allowedDomains).where(eq(allowedDomains.chatId, chatId)),
  ]);

  if (rulesRows.length === 0) {
    res.status(404).json({ error: 'Rules not found' });
    return;
  }

  const verdict = evaluateMessageModeration({
    chatKey: `sim_${chatId}`,
    userId: 'simulator_user',
    text,
    isForwarded,
    isAdmin,
    blockedDomains: blockedRows.map((d) => d.domain),
    allowedDomains: allowedRows.map((d) => d.domain),
    rules: rulesRows[0],
  });

  res.json({ verdict });
});

// Translation routes (Google Gemini API)
apiRouter.get('/chats/:chatId/translation', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }

  const [settingsRows, historyRows, usageStats] = await Promise.all([
    db.select().from(translationSettings).where(eq(translationSettings.chatId, chatId)).limit(1),
    db
      .select()
      .from(translationHistory)
      .where(eq(translationHistory.chatId, chatId))
      .orderBy(desc(translationHistory.createdAt))
      .limit(40),
    getTranslationUsageStats(chatId),
  ]);

  let providerStatus: {
    gemini: string;
    endpoint: string;
    model: string;
    keySource: string;
    endpointError?: string;
  };
  try {
    const cfg = getGeminiTranslationConfig();
    providerStatus = {
      gemini: cfg.configured ? 'ready' : 'missing_api_key',
      endpoint: cfg.endpoint,
      model: cfg.model,
      keySource: cfg.keySource,
    };
  } catch (err) {
    providerStatus = {
      gemini: 'invalid_endpoint',
      endpoint: DEFAULT_GEMINI_TRANSLATION_ENDPOINT,
      model: GEMINI_TRANSLATION_MODEL,
      keySource: 'missing',
      endpointError: err instanceof Error ? err.message : 'Invalid TRANSLATION_PROVIDER_URL',
    };
  }

  const rawSettings = settingsRows[0] ?? null;
  const normalizedSettings = rawSettings ? { ...rawSettings, provider: 'gemini' as const } : null;

  res.json({
    settings: normalizedSettings,
    history: historyRows,
    supportedLanguages: SUPPORTED_LANGUAGES,
    providerStatus,
    usageStats,
  });
});

apiRouter.put('/chats/:chatId/translation/settings', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageTranslation');
  if (!access.allowed) {
    res.status(403).json({ error: 'Translation permission required' });
    return;
  }
  const schema = z.object({
    enabled: z.boolean().optional(),
    provider: z.literal('gemini').optional(),
    autoDetect: z.boolean().optional(),
    autoTranslateMessages: z.boolean().optional(),
    autoTranslateChannelPosts: z.boolean().optional(),
    sourceLanguage: z.string().min(2).max(32).optional(),
    targetLanguage: z.string().min(2).max(32).optional(),
    displayMode: z.enum(['bilingual', 'translation_only']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid translation settings' });
    return;
  }

  try {
    const payload = {
      ...parsed.data,
      provider: 'gemini' as const,
      ...(parsed.data.sourceLanguage ? { sourceLanguage: normalizeLanguageInput(parsed.data.sourceLanguage).code } : {}),
      ...(parsed.data.targetLanguage ? { targetLanguage: normalizeLanguageInput(parsed.data.targetLanguage).code } : {}),
      updatedAt: new Date(),
    };

    const updated = await db
      .update(translationSettings)
      .set(payload)
      .where(eq(translationSettings.chatId, chatId))
      .returning();

    res.json({ settings: updated[0] });
  } catch (err) {
    if (err instanceof TranslationError) {
      res.status(err.statusCode).json({ error: err.message, errorCode: err.code });
      return;
    }
    res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid translation settings' });
  }
});

apiRouter.post('/chats/:chatId/translation/translate', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const schema = z.object({
    text: z.string().min(1).max(4000),
    sourceLanguage: z.string().min(2).max(32).optional(),
    targetLanguage: z.string().min(2).max(32).optional(),
    displayMode: z.enum(['bilingual', 'translation_only']).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Provide text (1-4000 chars) to translate' });
    return;
  }
  try {
    const result = await translateChatText({
      chatId,
      text: parsed.data.text,
      sourceLanguage: parsed.data.sourceLanguage,
      targetLanguage: parsed.data.targetLanguage,
      displayMode: parsed.data.displayMode,
    });
    res.json({ result });
  } catch (err) {
    if (err instanceof TranslationError) {
      res.status(err.statusCode).json({ error: err.message, errorCode: err.code });
      return;
    }
    res.status(502).json({ error: err instanceof Error ? err.message : 'Google Gemini translation error' });
  }
});

apiRouter.post('/translation/verify', async (_req: AuthRequest, res) => {
  const verification = await verifyGeminiTranslationIntegration();
  res.status(verification.ok ? 200 : verification.configured ? 502 : 503).json({ verification });
});

// Reactions routes
apiRouter.get('/chats/:chatId/reactions', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const rows = await db.select().from(reactionSettings).where(eq(reactionSettings.chatId, chatId)).limit(1);
  res.json({ settings: rows[0] ?? null });
});

apiRouter.put('/chats/:chatId/reactions', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageReactions');
  if (!access.allowed) {
    res.status(403).json({ error: 'Reactions permission required' });
    return;
  }
  const schema = z.object({
    enabled: z.boolean(),
    emojis: z.array(z.string().min(1).max(16)).min(1).max(16),
    selectionMode: z.enum(['random', 'first', 'rotate']),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid reaction settings' });
    return;
  }
  const updated = await db
    .update(reactionSettings)
    .set({ ...parsed.data, updatedAt: new Date() })
    .where(eq(reactionSettings.chatId, chatId))
    .returning();
  res.json({ settings: updated[0] });
});

// Automation & Scheduled Channel Publishing
apiRouter.get('/chats/:chatId/automation', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const [jobs, logs, posts] = await Promise.all([
    db.select().from(automationJobs).where(eq(automationJobs.chatId, chatId)).orderBy(desc(automationJobs.createdAt)),
    db.select().from(automationLogs).where(eq(automationLogs.chatId, chatId)).orderBy(desc(automationLogs.createdAt)).limit(40),
    db.select().from(scheduledMessages).where(eq(scheduledMessages.chatId, chatId)).orderBy(desc(scheduledMessages.createdAt)),
  ]);
  res.json({ jobs, logs, posts });
});

apiRouter.post('/chats/:chatId/automation/jobs', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageAutomation');
  if (!access.allowed) {
    res.status(403).json({ error: 'Automation permission required' });
    return;
  }
  const schema = z.object({
    name: z.string().min(1).max(120),
    jobType: z.enum(['scheduled_announcement', 'recurring_announcement', 'scheduled_cleanup', 'daily_report', 'custom_rule']),
    intervalMinutes: z.number().int().min(5).max(43200),
    enabled: z.boolean().default(true),
    config: z.record(z.string(), z.unknown()).default({}),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid automation job' });
    return;
  }

  const inserted = await db
    .insert(automationJobs)
    .values({
      chatId,
      name: parsed.data.name,
      jobType: parsed.data.jobType,
      intervalMinutes: parsed.data.intervalMinutes,
      enabled: parsed.data.enabled,
      config: parsed.data.config,
      nextRunAt: new Date(Date.now() + parsed.data.intervalMinutes * 60000),
    })
    .returning();

  res.status(201).json({ job: inserted[0] });
});

apiRouter.patch('/chats/:chatId/automation/jobs/:jobId', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const jobId = Number(req.params['jobId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageAutomation');
  if (!access.allowed) {
    res.status(403).json({ error: 'Automation permission required' });
    return;
  }
  const enabled = Boolean(req.body?.enabled);
  const updated = await db
    .update(automationJobs)
    .set({ enabled })
    .where(and(eq(automationJobs.id, jobId), eq(automationJobs.chatId, chatId)))
    .returning();
  res.json({ job: updated[0] });
});

apiRouter.delete('/chats/:chatId/automation/jobs/:jobId', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const jobId = Number(req.params['jobId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canManageAutomation');
  if (!access.allowed) {
    res.status(403).json({ error: 'Automation permission required' });
    return;
  }
  await db.delete(automationJobs).where(and(eq(automationJobs.id, jobId), eq(automationJobs.chatId, chatId)));
  res.json({ deleted: true });
});

apiRouter.post('/chats/:chatId/posts', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canPublish');
  if (!access.allowed && !access.isOwner) {
    res.status(403).json({ error: 'Publish permission required' });
    return;
  }
  const schema = z.object({
    title: z.string().min(1).max(160),
    content: z.string().min(1).max(4000),
    parseMode: z.enum(['HTML', 'Markdown']).default('HTML'),
    buttons: z.array(z.object({ text: z.string().min(1).max(60), url: z.string().url() })).max(6).default([]),
    status: z.enum(['draft', 'pending_approval', 'scheduled', 'publish_now']).default('draft'),
    scheduledFor: z.string().optional(),
    crossPublishChatIds: z.array(z.number().int()).max(10).default([]),
    pinAfterPublish: z.boolean().default(false),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid post payload' });
    return;
  }

  // Verify user also owns/has publish access to any cross-published target chats
  for (const targetId of parsed.data.crossPublishChatIds) {
    const targetAccess = await checkChatAccess(req.dbUser!.id, targetId, 'canPublish');
    if (!targetAccess.allowed && !targetAccess.isOwner) {
      res.status(403).json({ error: `Access denied for cross-publish target chat #${targetId}` });
      return;
    }
  }

  const initialStatus = parsed.data.status === 'publish_now' ? 'scheduled' : parsed.data.status;
  const inserted = await db
    .insert(scheduledMessages)
    .values({
      chatId,
      authorUserId: req.dbUser!.id,
      title: parsed.data.title,
      content: parsed.data.content,
      parseMode: parsed.data.parseMode,
      buttons: parsed.data.buttons,
      status: initialStatus,
      crossPublishChatIds: parsed.data.crossPublishChatIds,
      pinAfterPublish: parsed.data.pinAfterPublish,
      scheduledFor: parsed.data.scheduledFor ? new Date(parsed.data.scheduledFor) : new Date(),
    })
    .returning();

  if (parsed.data.status === 'publish_now') {
    const bot = await getBotForChat(chatId);
    const outcome = await publishScheduledPostNow(bot, inserted[0].id);
    const refreshed = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, inserted[0].id)).limit(1);
    res.status(201).json({ post: refreshed[0], publishOutcome: outcome });
    return;
  }

  res.status(201).json({ post: inserted[0] });
});

apiRouter.post('/chats/:chatId/posts/:postId/publish', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const postId = Number(req.params['postId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canPublish');
  if (!access.allowed && !access.isOwner) {
    res.status(403).json({ error: 'Publish permission required' });
    return;
  }
  const bot = await getBotForChat(chatId);
  const outcome = await publishScheduledPostNow(bot, postId);
  const refreshed = await db.select().from(scheduledMessages).where(eq(scheduledMessages.id, postId)).limit(1);
  res.json({ post: refreshed[0], outcome });
});

apiRouter.delete('/chats/:chatId/posts/:postId', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const postId = Number(req.params['postId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'canPublish');
  if (!access.allowed && !access.isOwner) {
    res.status(403).json({ error: 'Publish permission required' });
    return;
  }
  await db.delete(scheduledMessages).where(and(eq(scheduledMessages.id, postId), eq(scheduledMessages.chatId, chatId)));
  res.json({ deleted: true });
});

// Instant broadcast announcement across connected Telegram groups and/or channels
apiRouter.get('/broadcast/history', async (req: AuthRequest, res) => {
  const rows = await db
    .select()
    .from(auditLogs)
    .where(and(eq(auditLogs.userId, req.dbUser!.id), eq(auditLogs.action, 'instant_group_broadcast')))
    .orderBy(desc(auditLogs.createdAt))
    .limit(25);

  const history = rows.map((r) => {
    const details = (r.details || {}) as Record<string, unknown>;
    return {
      id: r.id,
      message: String(details['message'] || ''),
      parseMode: String(details['parseMode'] || 'HTML') as 'HTML' | 'Markdown' | 'plain',
      buttons: Array.isArray(details['buttons'])
        ? (details['buttons'] as Array<{ text: string; url: string }>)
        : [],
      targetTypes: Array.isArray(details['targetTypes'])
        ? (details['targetTypes'] as Array<'group' | 'supergroup' | 'channel'>)
        : ['group', 'supergroup'],
      pinMessage: Boolean(details['pinMessage']),
      disableNotification: Boolean(details['disableNotification']),
      totalTargets: Number(details['totalTargets'] || 0),
      sentCount: Number(details['sentCount'] || 0),
      failedCount: Number(details['failedCount'] || 0),
      createdAt: r.createdAt,
    };
  });

  res.json({ history });
});

apiRouter.post('/broadcast/groups', async (req: AuthRequest, res) => {
  const schema = z.object({
    message: z.string().trim().min(1, 'Announcement message is required').max(4096, 'Telegram message limit is 4096 characters'),
    parseMode: z.enum(['HTML', 'Markdown', 'plain']).default('HTML'),
    pinMessage: z.boolean().default(false),
    disableNotification: z.boolean().default(false),
    botRecordId: z.number().int().positive().nullable().optional(),
    targetTypes: z.array(z.enum(['group', 'supergroup', 'channel'])).min(1).default(['group', 'supergroup']),
    buttons: z
      .array(
        z.object({
          text: z.string().trim().min(1).max(64),
          url: z
            .string()
            .trim()
            .url()
            .refine((u) => u.startsWith('https://') || u.startsWith('http://'), 'Inline button URL must use http or https'),
        }),
      )
      .max(6)
      .default([]),
    chatIds: z.array(z.number().int().positive()).max(100).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid broadcast payload' });
    return;
  }

  const accessibleChatIds = await getAccessibleChatIds(req.dbUser!.id);
  if (accessibleChatIds.length === 0) {
    res.status(400).json({ error: 'No connected Telegram groups or channels found. Register a chat first.' });
    return;
  }

  const chatRows = await db
    .select()
    .from(telegramChats)
    .where(inArray(telegramChats.id, accessibleChatIds))
    .orderBy(desc(telegramChats.updatedAt));

  const allowedTypes = new Set(parsed.data.targetTypes);
  const targetFilterSet = parsed.data.chatIds ? new Set(parsed.data.chatIds) : null;
  const targetChats = chatRows.filter((c) => {
    if (c.status === 'disconnected') return false;
    if (!allowedTypes.has(c.chatType as 'group' | 'supergroup' | 'channel')) return false;
    if (parsed.data.botRecordId && c.botRecordId !== parsed.data.botRecordId) return false;
    if (targetFilterSet && !targetFilterSet.has(c.id)) return false;
    return true;
  });

  if (targetChats.length === 0) {
    res.status(400).json({ error: 'No active connected Telegram chats matched your selection.' });
    return;
  }

  const replyMarkup =
    parsed.data.buttons.length > 0
      ? { inline_keyboard: parsed.data.buttons.map((b) => [{ text: b.text, url: b.url }]) }
      : undefined;

  const botPool = new Map<number | null, Telegraf | null>();
  const results: Array<{
    chatId: number;
    telegramChatId: string;
    title: string;
    chatType: string;
    status: 'sent' | 'failed' | 'skipped';
    telegramMessageId?: string;
    pinned?: boolean;
    error?: string;
  }> = [];

  for (const targetChat of targetChats) {
    const access = await checkChatAccess(req.dbUser!.id, targetChat.id, 'canPublish');
    if (!access.allowed && !access.isOwner) {
      results.push({
        chatId: targetChat.id,
        telegramChatId: targetChat.telegramChatId,
        title: targetChat.title,
        chatType: targetChat.chatType,
        status: 'skipped',
        error: 'Publish permission required for this chat',
      });
      continue;
    }

    const botKey = targetChat.botRecordId ?? null;
    if (!botPool.has(botKey)) {
      botPool.set(botKey, await resolveBotByRecordId(botKey));
    }
    const bot = botPool.get(botKey) ?? null;
    if (!bot) {
      results.push({
        chatId: targetChat.id,
        telegramChatId: targetChat.telegramChatId,
        title: targetChat.title,
        chatType: targetChat.chatType,
        status: 'failed',
        error: 'No active Telegram bot token connected for this chat',
      });
      continue;
    }

    try {
      const sendOptions: {
        parse_mode?: 'HTML' | 'Markdown';
        disable_notification?: boolean;
        reply_markup?: { inline_keyboard: Array<Array<{ text: string; url: string }>> };
      } = {
        disable_notification: parsed.data.disableNotification,
      };
      if (parsed.data.parseMode === 'HTML') sendOptions.parse_mode = 'HTML';
      if (parsed.data.parseMode === 'Markdown') sendOptions.parse_mode = 'Markdown';
      if (replyMarkup) sendOptions.reply_markup = replyMarkup;

      const sent = await withExponentialBackoff(() =>
        bot.telegram.sendMessage(targetChat.telegramChatId, parsed.data.message, sendOptions),
      );

      let pinned = false;
      if (parsed.data.pinMessage) {
        try {
          await bot.telegram.pinChatMessage(targetChat.telegramChatId, sent.message_id, {
            disable_notification: true,
          });
          pinned = true;
        } catch (pinErr) {
          logger.warn('broadcast', 'Announcement sent but pin skipped (missing permission)', {
            chatId: targetChat.id,
            error: pinErr instanceof Error ? pinErr.message : String(pinErr),
          });
        }
      }

      await db.insert(analyticsEvents).values({
        chatId: targetChat.id,
        eventType: 'broadcast_sent',
        dataSource: 'telegram_api',
        metricValue: 1,
        metadata: {
          telegramMessageId: String(sent.message_id),
          chatType: targetChat.chatType,
          parseMode: parsed.data.parseMode,
          buttonsCount: parsed.data.buttons.length,
          pinned,
        },
        expiresAt: new Date(Date.now() + 90 * 86400 * 1000),
      });

      results.push({
        chatId: targetChat.id,
        telegramChatId: targetChat.telegramChatId,
        title: targetChat.title,
        chatType: targetChat.chatType,
        status: 'sent',
        telegramMessageId: String(sent.message_id),
        pinned,
      });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      logger.warn('broadcast', 'Broadcast delivery failed', {
        chatId: targetChat.id,
        telegramChatId: targetChat.telegramChatId,
        error: errMsg,
      });
      results.push({
        chatId: targetChat.id,
        telegramChatId: targetChat.telegramChatId,
        title: targetChat.title,
        chatType: targetChat.chatType,
        status: 'failed',
        error: errMsg,
      });
    }
  }

  const sentCount = results.filter((r) => r.status === 'sent').length;
  const failedCount = results.filter((r) => r.status !== 'sent').length;

  await writeAudit({
    userId: req.dbUser!.id,
    actorEmail: req.dbUser!.email,
    action: 'instant_group_broadcast',
    resourceType: 'telegram_broadcast',
    details: {
      message: parsed.data.message,
      parseMode: parsed.data.parseMode,
      buttons: parsed.data.buttons,
      targetTypes: parsed.data.targetTypes,
      pinMessage: parsed.data.pinMessage,
      disableNotification: parsed.data.disableNotification,
      totalTargets: targetChats.length,
      sentCount,
      failedCount,
    },
    ipAddress: req.ip,
  });

  res.json({
    ok: sentCount > 0,
    totalTargets: targetChats.length,
    sentCount,
    failedCount,
    results,
  });
});

// AI Assistant endpoint
apiRouter.post('/ai/assist', async (req: AuthRequest, res) => {
  const schema = z.object({
    chatId: z.number().int(),
    task: z.enum([
      'summarize_messages',
      'rewrite_content',
      'correct_grammar',
      'generate_caption',
      'generate_hashtags',
      'generate_welcome',
      'answer_faq',
      'summarize_report',
      'explain_moderation',
    ]),
    input: z.string().min(1).max(4000),
    context: z.string().max(3000).optional(),
    language: z.string().max(32).optional(),
    tone: z.string().max(32).optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid AI request' });
    return;
  }
  const access = await checkChatAccess(req.dbUser!.id, parsed.data.chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const cs = await db.select().from(chatSettings).where(eq(chatSettings.chatId, parsed.data.chatId)).limit(1);
  if (!cs[0]?.aiEnabled) {
    res.status(403).json({ error: 'AI Assistance is currently disabled for this chat. Enable it in Chat Settings (owner-only).' });
    return;
  }

  try {
    const result = await runAiAssistantTask(parsed.data);
    res.json(result);
  } catch (err) {
    res.status(502).json({ error: err instanceof Error ? err.message : 'AI request failed' });
  }
});

// Analytics & Export
apiRouter.get('/analytics', async (req: AuthRequest, res) => {
  const timeframe = (['daily', 'weekly', 'monthly'].includes(String(req.query['timeframe']))
    ? String(req.query['timeframe'])
    : 'weekly') as 'daily' | 'weekly' | 'monthly';
  const requestedChatId = req.query['chatId'] ? Number(req.query['chatId']) : null;
  const accessible = await getAccessibleChatIds(req.dbUser!.id);
  const targetIds = requestedChatId ? (accessible.includes(requestedChatId) ? [requestedChatId] : []) : accessible;

  const summary = await getAnalyticsSummaryForChats(targetIds, timeframe);
  res.json({ summary });
});

apiRouter.get('/analytics/export', async (req: AuthRequest, res) => {
  const format = req.query['format'] === 'csv' ? 'csv' : 'json';
  const timeframe = (['daily', 'weekly', 'monthly'].includes(String(req.query['timeframe']))
    ? String(req.query['timeframe'])
    : 'weekly') as 'daily' | 'weekly' | 'monthly';
  const requestedChatId = req.query['chatId'] ? Number(req.query['chatId']) : null;
  const accessible = await getAccessibleChatIds(req.dbUser!.id);
  const targetIds = requestedChatId ? (accessible.includes(requestedChatId) ? [requestedChatId] : []) : accessible;

  const summary = await getAnalyticsSummaryForChats(targetIds, timeframe);
  if (format === 'csv') {
    const csv = buildAnalyticsCsv(summary);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="afx-guard-analytics-${timeframe}.csv"`);
    res.send(csv);
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="afx-guard-analytics-${timeframe}.json"`);
  res.json(summary);
});

// Admin Management & Two-Step Approvals (Owner-only enforcement)
apiRouter.get('/chats/:chatId/admins', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId);
  if (!access.allowed) {
    res.status(403).json({ error: 'Access denied' });
    return;
  }
  const [owners, admins] = await Promise.all([
    db.select().from(chatOwners).where(eq(chatOwners.chatId, chatId)),
    db.select().from(chatAdministrators).where(eq(chatAdministrators.chatId, chatId)),
  ]);
  res.json({ owners, admins, isOwner: access.isOwner });
});

apiRouter.post('/chats/:chatId/admins', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'owner_only');
  if (!access.allowed) {
    await recordSecurityEvent({
      chatId,
      eventType: 'unauthorized_config_attempt',
      severity: 'critical',
      description: `Non-owner (${req.dbUser!.email}) attempted to add/modify chat administrators.`,
    });
    res.status(403).json({ error: 'Owner authorization required to manage administrators.' });
    return;
  }

  const schema = z.object({
    telegramUserId: z.string().min(1).max(32),
    telegramUsername: z.string().max(64).optional(),
    email: z.string().email().optional(),
    roleName: z.string().min(1).max(40).default('moderator'),
    canManageModeration: z.boolean().default(true),
    canManageTranslation: z.boolean().default(true),
    canManageAutomation: z.boolean().default(false),
    canManageReactions: z.boolean().default(true),
    canPublish: z.boolean().default(false),
    canViewLogs: z.boolean().default(true),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid administrator payload' });
    return;
  }

  let linkedUserId: number | null = null;
  if (parsed.data.email) {
    const matched = await db.select().from(users).where(eq(users.email, parsed.data.email)).limit(1);
    if (matched.length > 0) linkedUserId = matched[0].id;
  }

  const row = await db
    .insert(chatAdministrators)
    .values({
      chatId,
      userId: linkedUserId,
      telegramUserId: parsed.data.telegramUserId,
      telegramUsername: parsed.data.telegramUsername ?? null,
      roleName: parsed.data.roleName,
      canManageModeration: parsed.data.canManageModeration,
      canManageTranslation: parsed.data.canManageTranslation,
      canManageAutomation: parsed.data.canManageAutomation,
      canManageReactions: parsed.data.canManageReactions,
      canPublish: parsed.data.canPublish,
      canViewLogs: parsed.data.canViewLogs,
      addedByUserId: req.dbUser!.id,
    })
    .onConflictDoUpdate({
      target: [chatAdministrators.chatId, chatAdministrators.telegramUserId],
      set: {
        userId: linkedUserId,
        telegramUsername: parsed.data.telegramUsername ?? null,
        roleName: parsed.data.roleName,
        canManageModeration: parsed.data.canManageModeration,
        canManageTranslation: parsed.data.canManageTranslation,
        canManageAutomation: parsed.data.canManageAutomation,
        canManageReactions: parsed.data.canManageReactions,
        canPublish: parsed.data.canPublish,
        canViewLogs: parsed.data.canViewLogs,
      },
    })
    .returning();

  await recordSecurityEvent({
    chatId,
    eventType: 'admin_promoted',
    severity: 'info',
    actorTelegramId: parsed.data.telegramUserId,
    description: `Role '${parsed.data.roleName}' assigned to ${parsed.data.telegramUserId} by owner ${req.dbUser!.email}.`,
  });

  res.status(201).json({ admin: row[0] });
});

apiRouter.delete('/chats/:chatId/admins/:adminId', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const adminId = Number(req.params['adminId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'owner_only');
  if (!access.allowed) {
    res.status(403).json({ error: 'Owner authorization required' });
    return;
  }
  await db.delete(chatAdministrators).where(and(eq(chatAdministrators.id, adminId), eq(chatAdministrators.chatId, chatId)));
  await recordSecurityEvent({
    chatId,
    eventType: 'admin_removed',
    severity: 'info',
    description: `Custom admin record #${adminId} removed by owner ${req.dbUser!.email}.`,
  });
  res.json({ deleted: true });
});

// Two-step approval workflow for sensitive operations
apiRouter.post('/chats/:chatId/approvals/request', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'owner_only');
  if (!access.allowed) {
    res.status(403).json({ error: 'Owner authorization required' });
    return;
  }
  const action = String(req.body?.action || '');
  if (!['emergency_lockdown', 'purge_chat_data', 'disable_moderation'].includes(action)) {
    res.status(400).json({ error: 'Invalid sensitive action' });
    return;
  }
  const settingsRows = await db.select().from(chatSettings).where(eq(chatSettings.chatId, chatId)).limit(1);
  const current = settingsRows[0]?.pendingApprovals ?? [];
  const approval = {
    id: crypto.randomUUID(),
    action,
    payload: (req.body?.payload as Record<string, unknown>) || {},
    requestedBy: req.dbUser!.email,
    createdAt: new Date().toISOString(),
  };
  await db
    .update(chatSettings)
    .set({ pendingApprovals: [...current.slice(-9), approval], updatedAt: new Date() })
    .where(eq(chatSettings.chatId, chatId));
  res.status(201).json({ approval });
});

apiRouter.post('/chats/:chatId/approvals/:approvalId/confirm', async (req: AuthRequest, res) => {
  const chatId = Number(req.params['chatId']);
  const approvalId = req.params['approvalId'];
  const access = await checkChatAccess(req.dbUser!.id, chatId, 'owner_only');
  if (!access.allowed) {
    res.status(403).json({ error: 'Owner authorization required' });
    return;
  }
  const settingsRows = await db.select().from(chatSettings).where(eq(chatSettings.chatId, chatId)).limit(1);
  const current = settingsRows[0]?.pendingApprovals ?? [];
  const target = current.find((a) => a.id === approvalId);
  if (!target) {
    res.status(404).json({ error: 'Approval token not found or already executed' });
    return;
  }

  const remaining = current.filter((a) => a.id !== approvalId);
  if (target.action === 'emergency_lockdown') {
    const activate = Boolean(target.payload['activate'] ?? true);
    await db
      .update(chatSettings)
      .set({ emergencyLockdown: activate, pendingApprovals: remaining, updatedAt: new Date() })
      .where(eq(chatSettings.chatId, chatId));
    await db
      .update(telegramChats)
      .set({ status: activate ? 'lockdown' : 'active', updatedAt: new Date() })
      .where(eq(telegramChats.id, chatId));
  } else if (target.action === 'disable_moderation') {
    await db
      .update(moderationRules)
      .set({ antiSpamEnabled: false, linkProtectionEnabled: false, updatedAt: new Date() })
      .where(eq(moderationRules.chatId, chatId));
    await db.update(chatSettings).set({ pendingApprovals: remaining, updatedAt: new Date() }).where(eq(chatSettings.chatId, chatId));
  } else if (target.action === 'purge_chat_data') {
    await db.delete(telegramChats).where(eq(telegramChats.id, chatId));
    res.json({ executed: target.action, purged: true });
    return;
  }

  await recordSecurityEvent({
    chatId,
    eventType: 'two_step_approval',
    severity: 'warning',
    description: `Two-step operation '${target.action}' confirmed by owner ${req.dbUser!.email}.`,
  });
  res.json({ executed: target.action });
});

// Security Events & Activity Audit Logs
apiRouter.get('/security/events', async (req: AuthRequest, res) => {
  const chatIds = await getAccessibleChatIds(req.dbUser!.id);
  if (chatIds.length === 0) {
    res.json({ events: [] });
    return;
  }
  const events = await db
    .select()
    .from(securityEvents)
    .where(inArray(securityEvents.chatId, chatIds))
    .orderBy(desc(securityEvents.createdAt))
    .limit(100);
  res.json({ events });
});

apiRouter.post('/security/events/:eventId/resolve', async (req: AuthRequest, res) => {
  const eventId = Number(req.params['eventId']);
  const rows = await db.select().from(securityEvents).where(eq(securityEvents.id, eventId)).limit(1);
  if (rows.length === 0 || !rows[0].chatId) {
    res.status(404).json({ error: 'Security event not found' });
    return;
  }
  const access = await checkChatAccess(req.dbUser!.id, rows[0].chatId, 'owner_only');
  if (!access.allowed) {
    res.status(403).json({ error: 'Owner authorization required' });
    return;
  }
  const updated = await db
    .update(securityEvents)
    .set({ resolved: true })
    .where(eq(securityEvents.id, eventId))
    .returning();
  res.json({ event: updated[0] });
});

apiRouter.get('/audit-logs', async (req: AuthRequest, res) => {
  const chatIds = await getAccessibleChatIds(req.dbUser!.id);
  const page = Math.max(1, Number(req.query['page']) || 1);
  const limit = 25;
  const offset = (page - 1) * limit;

  const logs =
    chatIds.length > 0
      ? await db
          .select()
          .from(auditLogs)
          .where(inArray(auditLogs.chatId, chatIds))
          .orderBy(desc(auditLogs.createdAt))
          .limit(limit)
          .offset(offset)
      : await db
          .select()
          .from(auditLogs)
          .where(eq(auditLogs.userId, req.dbUser!.id))
          .orderBy(desc(auditLogs.createdAt))
          .limit(limit)
          .offset(offset);

  res.json({ logs, page });
});

// Backups & Privacy
apiRouter.get('/backups', async (req: AuthRequest, res) => {
  const rows = await db
    .select({
      id: backupRecords.id,
      chatId: backupRecords.chatId,
      backupType: backupRecords.backupType,
      format: backupRecords.format,
      sizeBytes: backupRecords.sizeBytes,
      createdAt: backupRecords.createdAt,
      payload: backupRecords.payload,
    })
    .from(backupRecords)
    .where(eq(backupRecords.userId, req.dbUser!.id))
    .orderBy(desc(backupRecords.createdAt))
    .limit(30);
  res.json({ backups: rows });
});

apiRouter.post('/backups/create', async (req: AuthRequest, res) => {
  const chatId = req.body?.chatId ? Number(req.body.chatId) : null;
  const backupType = String(req.body?.backupType || 'full_export');

  let payload: Record<string, unknown> = {};
  if (chatId) {
    const access = await checkChatAccess(req.dbUser!.id, chatId, 'owner_only');
    if (!access.allowed) {
      res.status(403).json({ error: 'Owner authorization required to export chat configuration.' });
      return;
    }
    const [chat, settings, rules, trans, react, posts] = await Promise.all([
      db.select().from(telegramChats).where(eq(telegramChats.id, chatId)),
      db.select().from(chatSettings).where(eq(chatSettings.chatId, chatId)),
      db.select().from(moderationRules).where(eq(moderationRules.chatId, chatId)),
      db.select().from(translationSettings).where(eq(translationSettings.chatId, chatId)),
      db.select().from(reactionSettings).where(eq(reactionSettings.chatId, chatId)),
      db.select().from(scheduledMessages).where(eq(scheduledMessages.chatId, chatId)),
    ]);
    payload = {
      exportedAt: new Date().toISOString(),
      chat: chat[0],
      settings: settings[0] ? { ...settings[0], encryptedSecrets: undefined } : null,
      moderationRules: rules[0],
      translationSettings: trans[0],
      reactionSettings: react[0],
      scheduledMessages: posts,
    };
  } else {
    const chatIds = await getAccessibleChatIds(req.dbUser!.id);
    const chats = chatIds.length > 0 ? await db.select().from(telegramChats).where(inArray(telegramChats.id, chatIds)) : [];
    payload = {
      exportedAt: new Date().toISOString(),
      user: req.dbUser,
      chats,
    };
  }

  const jsonSize = Buffer.byteLength(JSON.stringify(payload), 'utf8');
  const inserted = await db
    .insert(backupRecords)
    .values({
      chatId,
      userId: req.dbUser!.id,
      backupType,
      format: 'json',
      sizeBytes: jsonSize,
      payload,
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    })
    .returning();

  res.status(201).json({ backup: inserted[0] });
});

apiRouter.delete('/privacy/personal-data', async (req: AuthRequest, res) => {
  await db.delete(backupRecords).where(eq(backupRecords.userId, req.dbUser!.id));
  await db
    .update(users)
    .set({ telegramUserId: null, telegramUsername: null, preferredLanguage: 'en', updatedAt: new Date() })
    .where(eq(users.id, req.dbUser!.id));
  res.json({ cleared: true });
});

// Integrations (never returns raw credentials)
apiRouter.get('/integrations', async (req: AuthRequest, res) => {
  const [rows, userBots] = await Promise.all([
    db
      .select({
        id: integrations.id,
        provider: integrations.provider,
        displayName: integrations.displayName,
        status: integrations.status,
        configSummary: integrations.configSummary,
        lastCheckedAt: integrations.lastCheckedAt,
        updatedAt: integrations.updatedAt,
      })
      .from(integrations)
      .where(eq(integrations.userId, req.dbUser!.id)),
    db
      .select({ id: telegramBots.id, botUsername: telegramBots.botUsername, status: telegramBots.status })
      .from(telegramBots)
      .where(eq(telegramBots.userId, req.dbUser!.id)),
  ]);

  const activeConnectedBot = userBots.find((b) => b.status === 'connected');
  let geminiTranslation = 'missing_api_key';
  let geminiTranslationEndpoint = DEFAULT_GEMINI_TRANSLATION_ENDPOINT;
  try {
    const cfg = getGeminiTranslationConfig();
    geminiTranslation = cfg.configured ? 'ready' : 'missing_api_key';
    geminiTranslationEndpoint = cfg.endpoint;
  } catch {
    geminiTranslation = 'invalid_endpoint';
  }

  res.json({
    integrations: rows,
    environmentStatus: {
      telegramBot: activeConnectedBot || getBotInstance() ? 'connected' : 'awaiting_connection',
      telegramBotUsername: activeConnectedBot?.botUsername || getBotUsername(),
      connectedBotsCount: userBots.length,
      geminiAi: isAiConfigured() ? 'connected' : 'awaiting_env_key',
      geminiTranslation,
      geminiTranslationEndpoint,
      geminiTranslationModel: GEMINI_TRANSLATION_MODEL,
      webhookUrl: process.env['APP_URL'] ? `${process.env['APP_URL'].replace(/\/$/, '')}/api/telegram/webhook` : null,
    },
  });
});

apiRouter.put('/integrations/:provider', async (req: AuthRequest, res) => {
  const provider = String(req.params['provider']).slice(0, 40);
  const schema = z.object({
    displayName: z.string().min(1).max(80),
    status: z.enum(['configured', 'disabled']),
    configSummary: z.record(z.string(), z.unknown()).default({}),
    webhookEndpoint: z.string().url().optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid integration settings' });
    return;
  }

  const encrypted = parsed.data.webhookEndpoint ? encryptText(parsed.data.webhookEndpoint) : null;
  const row = await db
    .insert(integrations)
    .values({
      userId: req.dbUser!.id,
      provider,
      displayName: parsed.data.displayName,
      status: parsed.data.status,
      configSummary: parsed.data.configSummary,
      encryptedCredentials: encrypted,
      lastCheckedAt: new Date(),
      updatedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [integrations.userId, integrations.provider],
      set: {
        displayName: parsed.data.displayName,
        status: parsed.data.status,
        configSummary: parsed.data.configSummary,
        ...(encrypted ? { encryptedCredentials: encrypted } : {}),
        lastCheckedAt: new Date(),
        updatedAt: new Date(),
      },
    })
    .returning({
      id: integrations.id,
      provider: integrations.provider,
      displayName: integrations.displayName,
      status: integrations.status,
      configSummary: integrations.configSummary,
      lastCheckedAt: integrations.lastCheckedAt,
    });

  res.json({ integration: row[0] });
});

// Download complete project ZIP (excludes node_modules, dist, .git, .env, firebase-applet-config.json secrets)
apiRouter.get('/project/download-zip', (_req: AuthRequest, res) => {
  const rootDir = process.cwd();
  const excluded = new Set(['node_modules', 'dist', '.git', '.env', '.env.local', 'bun.lock']);

  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', 'attachment; filename="afx-guard-platform.zip"');

  const archive = archiver('zip', { zlib: { level: 6 } });
  archive.on('error', (err: Error) => {
    logger.error('zip', 'Failed to archive project', { error: String(err) });
    if (!res.headersSent) res.status(500).json({ error: 'ZIP generation failed' });
  });
  archive.pipe(res);

  function addDir(currentDir: string, relBase: string) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      if (excluded.has(entry.name) || entry.name.startsWith('firebase-applet-config')) continue;
      const fullPath = path.join(currentDir, entry.name);
      const relPath = relBase ? path.join(relBase, entry.name) : entry.name;
      if (entry.isDirectory()) {
        addDir(fullPath, relPath);
      } else if (entry.isFile()) {
        archive.file(fullPath, { name: relPath });
      }
    }
  }

  addDir(rootDir, '');
  void archive.finalize();
});
