import { and, eq, lte } from 'drizzle-orm';
import type { Telegraf } from 'telegraf';
import { db } from '../../db/index.ts';
import {
  analyticsEvents,
  auditLogs,
  automationJobs,
  automationLogs,
  moderationEvents,
  scheduledMessages,
  securityEvents,
  telegramChats,
  translationHistory,
  userRestrictions,
  userSessions,
} from '../../db/schema.ts';
import { logger } from '../utils/logger.ts';
import { withExponentialBackoff } from '../utils/retry.ts';

let schedulerTimer: NodeJS.Timeout | null = null;
let isTickRunning = false;

export async function publishScheduledPostNow(bot: Telegraf | null, postId: number): Promise<{ ok: boolean; error?: string }> {
  const rows = await db
    .select()
    .from(scheduledMessages)
    .where(eq(scheduledMessages.id, postId))
    .limit(1);

  const post = rows[0];
  if (!post) return { ok: false, error: 'Scheduled message not found' };
  if (!bot) return { ok: false, error: 'Telegram bot token is not active; cannot dispatch to Telegram' };

  const targetChatIds = [post.chatId, ...post.crossPublishChatIds];
  let primaryMessageId: string | null = null;

  try {
    for (const cid of targetChatIds) {
      const chatRows = await db.select().from(telegramChats).where(eq(telegramChats.id, cid)).limit(1);
      const chat = chatRows[0];
      if (!chat || chat.status === 'disconnected') continue;

      const replyMarkup =
        post.buttons.length > 0
          ? { inline_keyboard: [post.buttons.map((b) => ({ text: b.text, url: b.url }))] }
          : undefined;

      const sent = await withExponentialBackoff(() =>
        bot.telegram.sendMessage(chat.telegramChatId, post.content, {
          parse_mode: post.parseMode === 'Markdown' ? 'Markdown' : 'HTML',
          reply_markup: replyMarkup,
        }),
      );

      if (cid === post.chatId) {
        primaryMessageId = String(sent.message_id);
      }

      if (post.pinAfterPublish) {
        try {
          await bot.telegram.pinChatMessage(chat.telegramChatId, sent.message_id, { disable_notification: true });
        } catch (pinErr) {
          logger.warn('automation', 'Pin after publish skipped (missing permission)', {
            chatId: cid,
            error: String(pinErr),
          });
        }
      }
    }

    await db
      .update(scheduledMessages)
      .set({
        status: 'published',
        publishedAt: new Date(),
        telegramMessageId: primaryMessageId,
        errorMessage: null,
      })
      .where(eq(scheduledMessages.id, postId));

    return { ok: true };
  } catch (err) {
    const errMsg = err instanceof Error ? err.message : String(err);
    await db
      .update(scheduledMessages)
      .set({ status: 'failed', errorMessage: errMsg })
      .where(eq(scheduledMessages.id, postId));
    return { ok: false, error: errMsg };
  }
}

export async function runAutomationTick(getBot: () => Telegraf | null): Promise<void> {
  if (isTickRunning) return;
  isTickRunning = true;
  const now = new Date();
  const bot = getBot();

  try {
    // 1. Publish due scheduled messages
    const duePosts = await db
      .select()
      .from(scheduledMessages)
      .where(and(eq(scheduledMessages.status, 'scheduled'), lte(scheduledMessages.scheduledFor, now)));

    for (const post of duePosts) {
      await publishScheduledPostNow(bot, post.id);
    }

    // 2. Execute due automation jobs with failure recovery & retry policy
    const dueJobs = await db
      .select()
      .from(automationJobs)
      .where(and(eq(automationJobs.enabled, true), lte(automationJobs.nextRunAt, now)));

    for (const job of dueJobs) {
      const startMs = Date.now();
      try {
        const chatRows = await db.select().from(telegramChats).where(eq(telegramChats.id, job.chatId)).limit(1);
        const chat = chatRows[0];

        if (!chat || chat.status === 'disconnected') {
          await db.update(automationJobs).set({ enabled: false, lastStatus: 'failed', lastError: 'Chat disconnected' }).where(eq(automationJobs.id, job.id));
          continue;
        }

        let summary = `Executed ${job.jobType}`;
        if (job.jobType === 'recurring_announcement' && bot) {
          const text = String(job.config['message'] || '');
          if (text) {
            await withExponentialBackoff(() => bot.telegram.sendMessage(chat.telegramChatId, text));
            summary = 'Dispatched recurring announcement to Telegram';
          }
        } else if (job.jobType === 'scheduled_cleanup') {
          await db.delete(moderationEvents).where(lte(moderationEvents.expiresAt, now));
          summary = 'Cleaned expired moderation logs for chat';
        }

        const nextRunAt = new Date(now.getTime() + Math.max(5, job.intervalMinutes) * 60000);
        await db
          .update(automationJobs)
          .set({
            lastStatus: 'success',
            lastError: null,
            retryCount: 0,
            lastRunAt: now,
            nextRunAt,
          })
          .where(eq(automationJobs.id, job.id));

        await db.insert(automationLogs).values({
          jobId: job.id,
          chatId: job.chatId,
          status: 'success',
          message: summary,
          durationMs: Date.now() - startMs,
          expiresAt: new Date(now.getTime() + 30 * 86400 * 1000),
        });
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const nextRetry = job.retryCount + 1;
        const exhausted = nextRetry > job.maxRetries;
        const nextRunAt = new Date(now.getTime() + (exhausted ? job.intervalMinutes : 5) * 60000);

        await db
          .update(automationJobs)
          .set({
            lastStatus: 'failed',
            lastError: errMsg,
            retryCount: exhausted ? 0 : nextRetry,
            enabled: !exhausted,
            lastRunAt: now,
            nextRunAt,
          })
          .where(eq(automationJobs.id, job.id));

        await db.insert(automationLogs).values({
          jobId: job.id,
          chatId: job.chatId,
          status: exhausted ? 'failed' : 'retrying',
          message: errMsg,
          durationMs: Date.now() - startMs,
          expiresAt: new Date(now.getTime() + 30 * 86400 * 1000),
        });
      }
    }

    // 3. Auto-unmute and auto-unban expired temporary restrictions
    const expiredRestrictions = await db
      .select()
      .from(userRestrictions)
      .where(
        and(
          eq(userRestrictions.active, true),
          eq(userRestrictions.isPermanent, false),
          lte(userRestrictions.expiresAt, now),
        ),
      );

    for (const r of expiredRestrictions) {
      if (bot) {
        const chatRows = await db.select().from(telegramChats).where(eq(telegramChats.id, r.chatId)).limit(1);
        const tgChatId = chatRows[0]?.telegramChatId;
        if (tgChatId) {
          try {
            if (r.restrictionType === 'ban') {
              await bot.telegram.unbanChatMember(tgChatId, Number(r.telegramUserId), { only_if_banned: true });
            } else {
              await bot.telegram.restrictChatMember(tgChatId, Number(r.telegramUserId), {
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
          } catch (tgErr) {
            logger.warn('automation', 'Failed to lift restriction on Telegram', { error: String(tgErr) });
          }
        }
      }

      await db
        .update(userRestrictions)
        .set({ active: false, liftedAt: now })
        .where(eq(userRestrictions.id, r.id));
    }

    // 4. Automatic retention cleanup for expired records
    await db.delete(moderationEvents).where(lte(moderationEvents.expiresAt, now));
    await db.delete(translationHistory).where(lte(translationHistory.expiresAt, now));
    await db.delete(automationLogs).where(lte(automationLogs.expiresAt, now));
    await db.delete(analyticsEvents).where(lte(analyticsEvents.expiresAt, now));
    await db.delete(securityEvents).where(lte(securityEvents.expiresAt, now));
    await db.delete(auditLogs).where(lte(auditLogs.expiresAt, now));
    await db.delete(userSessions).where(lte(userSessions.expiresAt, now));
  } catch (err) {
    logger.error('automation', 'Scheduler tick error', { error: String(err) });
  } finally {
    isTickRunning = false;
  }
}

export function startAutomationScheduler(getBot: () => Telegraf | null): void {
  if (schedulerTimer) return;
  schedulerTimer = setInterval(() => {
    void runAutomationTick(getBot);
  }, 30000);
  logger.info('automation', 'Background automation scheduler started (30s interval)');
}

export function stopAutomationScheduler(): void {
  if (schedulerTimer) {
    clearInterval(schedulerTimer);
    schedulerTimer = null;
    logger.info('automation', 'Background automation scheduler stopped');
  }
}
