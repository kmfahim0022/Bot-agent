import { and, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { Update } from 'telegraf/types';
import { db } from '../../db/index.ts';
import { moderationJobs, telegramBots, webhookUpdates } from '../../db/schema.ts';
import { decryptText } from '../utils/crypto.ts';
import { logger } from '../utils/logger.ts';

export interface EnqueueUpdateResult {
  duplicate: boolean;
  enqueued: boolean;
  webhookUpdateId?: number;
  jobId?: number;
}

export function extractUpdateMetadata(payload: Record<string, unknown>): {
  updateId: string;
  updateType: string;
  telegramChatId: string | null;
  telegramMessageId: string | null;
} {
  const updateId = String(payload['update_id'] ?? '');
  const types = [
    'message',
    'edited_message',
    'channel_post',
    'edited_channel_post',
    'callback_query',
    'my_chat_member',
    'chat_member',
    'chat_join_request',
  ];
  const updateType = types.find((t) => payload[t] !== undefined) || 'other';

  const body = (payload[updateType] as Record<string, unknown> | undefined) || {};
  const chatObj =
    (body['chat'] as Record<string, unknown> | undefined) ||
    ((body['message'] as Record<string, unknown> | undefined)?.['chat'] as Record<string, unknown> | undefined);
  const telegramChatId = chatObj?.['id'] !== undefined ? String(chatObj['id']) : null;
  const telegramMessageId = body['message_id'] !== undefined ? String(body['message_id']) : null;

  return { updateId, updateType, telegramChatId, telegramMessageId };
}

export function computeBackoffSeconds(retryCount: number): number {
  // Exponential backoff: 5s, 15s, 45s, 135s
  return Math.min(300, 5 * Math.pow(3, Math.max(0, retryCount - 1)));
}

export async function enqueueTelegramUpdate(params: {
  botRecordId: number | null;
  payload: Record<string, unknown>;
}): Promise<EnqueueUpdateResult> {
  const meta = extractUpdateMetadata(params.payload);
  if (!meta.updateId) {
    throw new Error('Missing Telegram update_id');
  }

  return db.transaction(async (tx) => {
    const insertedUpdate = await tx
      .insert(webhookUpdates)
      .values({
        botRecordId: params.botRecordId,
        updateId: meta.updateId,
        updateType: meta.updateType,
        telegramChatId: meta.telegramChatId,
        payload: params.payload,
        status: 'pending',
      })
      .onConflictDoNothing()
      .returning();

    if (insertedUpdate.length === 0) {
      return { duplicate: true, enqueued: false };
    }

    const upd = insertedUpdate[0];
    const idempotencyKey = `bot:${params.botRecordId ?? 'env'}:upd:${meta.updateId}`;

    const insertedJob = await tx
      .insert(moderationJobs)
      .values({
        botRecordId: params.botRecordId,
        webhookUpdateId: upd.id,
        telegramChatId: meta.telegramChatId,
        telegramMessageId: meta.telegramMessageId,
        idempotencyKey,
        jobType: meta.updateType,
        payload: params.payload,
        status: 'pending',
        retryCount: 0,
        maxRetries: 4,
        nextRetryAt: new Date(),
      })
      .onConflictDoNothing()
      .returning();

    if (insertedJob.length === 0) {
      await tx.delete(webhookUpdates).where(eq(webhookUpdates.id, upd.id));
      return { duplicate: true, enqueued: false };
    }

    if (params.botRecordId) {
      await tx
        .update(telegramBots)
        .set({ lastUpdateAt: new Date(), updatedAt: new Date() })
        .where(eq(telegramBots.id, params.botRecordId));
    }

    return {
      duplicate: false,
      enqueued: true,
      webhookUpdateId: upd.id,
      jobId: insertedJob[0]?.id,
    };
  });
}

export async function recoverStaleProcessingJobs(staleMs = 30000): Promise<number> {
  const cutoff = new Date(Date.now() - staleMs);
  const stale = await db
    .select()
    .from(moderationJobs)
    .where(and(eq(moderationJobs.status, 'processing'), lte(moderationJobs.lockedAt, cutoff)));

  let recovered = 0;
  for (const job of stale) {
    const nextRetry = job.retryCount + 1;
    const isDead = nextRetry >= job.maxRetries;
    await db
      .update(moderationJobs)
      .set({
        status: isDead ? 'dead_letter' : 'pending',
        retryCount: nextRetry,
        lockedAt: null,
        nextRetryAt: new Date(),
        lastError: 'Recovered after worker timeout or serverless interruption',
      })
      .where(eq(moderationJobs.id, job.id));

    if (isDead) {
      await db
        .update(webhookUpdates)
        .set({ status: 'dead_letter' })
        .where(eq(webhookUpdates.id, job.webhookUpdateId));
    }
    recovered += 1;
  }

  if (recovered > 0) {
    logger.warn('queue', 'Recovered stale processing jobs', { recovered });
  }
  return recovered;
}

export async function processPendingModerationJobs(
  dispatchUpdate: (botToken: string | null, botRecordId: number | null, update: Update) => Promise<void>,
  batchSize = 10,
): Promise<{ recovered: number; processed: number; succeeded: number; failed: number; deadLettered: number }> {
  const recovered = await recoverStaleProcessingJobs(30000);
  const now = new Date();

  const dueJobs = await db
    .select()
    .from(moderationJobs)
    .where(and(inArray(moderationJobs.status, ['pending', 'failed']), lte(moderationJobs.nextRetryAt, now)))
    .orderBy(moderationJobs.createdAt)
    .limit(batchSize);

  let processed = 0;
  let succeeded = 0;
  let failed = 0;
  let deadLettered = 0;

  for (const job of dueJobs) {
    // Atomic claim: only process if still pending/failed
    const claimed = await db
      .update(moderationJobs)
      .set({ status: 'processing', lockedAt: new Date() })
      .where(and(eq(moderationJobs.id, job.id), inArray(moderationJobs.status, ['pending', 'failed'])))
      .returning();

    if (claimed.length === 0) continue;
    processed += 1;
    const startMs = Date.now();

    try {
      let token: string | null = null;
      if (job.botRecordId) {
        const botRows = await db.select().from(telegramBots).where(eq(telegramBots.id, job.botRecordId)).limit(1);
        const botRow = botRows[0];
        if (!botRow || botRow.status === 'disconnected') {
          throw new Error('Connected bot is disconnected or missing');
        }
        token = decryptText(botRow.encryptedToken);
      }

      await dispatchUpdate(token, job.botRecordId, job.payload as unknown as Update);

      const durationMs = Date.now() - startMs;
      await db
        .update(moderationJobs)
        .set({
          status: 'completed',
          lockedAt: null,
          processingMs: durationMs,
          completedAt: new Date(),
          lastError: null,
        })
        .where(eq(moderationJobs.id, job.id));

      await db
        .update(webhookUpdates)
        .set({ status: 'completed', processedAt: new Date() })
        .where(eq(webhookUpdates.id, job.webhookUpdateId));

      succeeded += 1;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const nextRetryCount = job.retryCount + 1;
      const exhausted = nextRetryCount >= job.maxRetries;
      const backoffSec = computeBackoffSeconds(nextRetryCount);

      await db
        .update(moderationJobs)
        .set({
          status: exhausted ? 'dead_letter' : 'failed',
          retryCount: nextRetryCount,
          lockedAt: null,
          nextRetryAt: new Date(Date.now() + backoffSec * 1000),
          lastError: errMsg.slice(0, 500),
        })
        .where(eq(moderationJobs.id, job.id));

      await db
        .update(webhookUpdates)
        .set({ status: exhausted ? 'dead_letter' : 'failed' })
        .where(eq(webhookUpdates.id, job.webhookUpdateId));

      if (exhausted) deadLettered += 1;
      else failed += 1;

      logger.error('queue', 'Moderation job execution failed', {
        jobId: job.id,
        retryCount: nextRetryCount,
        deadLettered: exhausted,
        error: errMsg,
      });
    }
  }

  return { recovered, processed, succeeded, failed, deadLettered };
}

export async function retryDeadLetterJob(jobId: number, botIds?: number[]) {
  const rows = await db.select().from(moderationJobs).where(eq(moderationJobs.id, jobId)).limit(1);
  const job = rows[0];
  if (!job) return null;
  if (botIds && job.botRecordId && !botIds.includes(job.botRecordId)) {
    throw new Error('Access denied for this bot job');
  }

  const updated = await db
    .update(moderationJobs)
    .set({
      status: 'pending',
      retryCount: 0,
      lockedAt: null,
      nextRetryAt: new Date(),
      lastError: null,
    })
    .where(eq(moderationJobs.id, jobId))
    .returning();

  await db
    .update(webhookUpdates)
    .set({ status: 'pending' })
    .where(eq(webhookUpdates.id, job.webhookUpdateId));

  return updated[0];
}

export async function getQueueHealthStats(userBotIds?: number[]) {
  if (userBotIds && userBotIds.length === 0) {
    return {
      counts: {
        pending: 0,
        processing: 0,
        completed: 0,
        failed: 0,
        dead_letter: 0,
      },
      avgProcessingMs: 0,
      oldestPendingDelaySec: 0,
      recentJobs: [],
    };
  }

  const filter = userBotIds ? inArray(moderationJobs.botRecordId, userBotIds) : undefined;

  const grouped = await db
    .select({
      status: moderationJobs.status,
      count: sql<number>`count(*)`,
      avgMs: sql<number>`coalesce(avg(${moderationJobs.processingMs}), 0)`,
    })
    .from(moderationJobs)
    .where(filter)
    .groupBy(moderationJobs.status);

  const counts = {
    pending: 0,
    processing: 0,
    completed: 0,
    failed: 0,
    dead_letter: 0,
  };
  let avgProcessingMs = 0;

  for (const row of grouped) {
    if (row.status in counts) {
      counts[row.status as keyof typeof counts] = Number(row.count);
    }
    if (row.status === 'completed') {
      avgProcessingMs = Math.round(Number(row.avgMs));
    }
  }

  const oldestPending = await db
    .select({ createdAt: moderationJobs.createdAt })
    .from(moderationJobs)
    .where(and(eq(moderationJobs.status, 'pending'), ...(filter ? [filter] : [])))
    .orderBy(moderationJobs.createdAt)
    .limit(1);

  const oldestPendingDelaySec =
    oldestPending.length > 0 ? Math.max(0, Math.round((Date.now() - oldestPending[0].createdAt.getTime()) / 1000)) : 0;

  const recentJobs = await db
    .select({
      id: moderationJobs.id,
      botRecordId: moderationJobs.botRecordId,
      jobType: moderationJobs.jobType,
      telegramChatId: moderationJobs.telegramChatId,
      status: moderationJobs.status,
      retryCount: moderationJobs.retryCount,
      maxRetries: moderationJobs.maxRetries,
      lastError: moderationJobs.lastError,
      processingMs: moderationJobs.processingMs,
      createdAt: moderationJobs.createdAt,
      completedAt: moderationJobs.completedAt,
    })
    .from(moderationJobs)
    .where(filter)
    .orderBy(desc(moderationJobs.createdAt))
    .limit(20);

  return {
    counts,
    avgProcessingMs,
    oldestPendingDelaySec,
    recentJobs,
  };
}
