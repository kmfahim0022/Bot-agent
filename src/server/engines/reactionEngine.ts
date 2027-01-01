import { eq } from 'drizzle-orm';
import type { Telegraf } from 'telegraf';
import { db } from '../../db/index.ts';
import { analyticsEvents, reactionSettings } from '../../db/schema.ts';
import { logger } from '../utils/logger.ts';
import { withExponentialBackoff } from '../utils/retry.ts';

let rotationCursor = 0;

export function pickReactionEmoji(emojis: string[], mode: string): string {
  const valid = emojis.filter((e) => e.trim().length > 0);
  if (valid.length === 0) return '👍';
  if (mode === 'first') return valid[0];
  if (mode === 'rotate') {
    const picked = valid[rotationCursor % valid.length];
    rotationCursor += 1;
    return picked;
  }
  return valid[Math.floor(Math.random() * valid.length)];
}

export async function applyAutomaticReaction(
  bot: Telegraf,
  dbChatId: number,
  telegramChatId: string,
  messageId: number,
): Promise<{ applied: boolean; emoji?: string; error?: string }> {
  const rows = await db
    .select()
    .from(reactionSettings)
    .where(eq(reactionSettings.chatId, dbChatId))
    .limit(1);

  const settings = rows[0];
  if (!settings || !settings.enabled) {
    return { applied: false };
  }

  const emoji = pickReactionEmoji(settings.emojis, settings.selectionMode);

  try {
    await withExponentialBackoff(() =>
      bot.telegram.callApi('setMessageReaction', {
        chat_id: telegramChatId,
        message_id: messageId,
        reaction: [{ type: 'emoji', emoji: emoji as never }],
      }),
    );

    await db
      .update(reactionSettings)
      .set({
        lastReactionAt: new Date(),
        totalReactionsSent: settings.totalReactionsSent + 1,
        lastError: null,
        updatedAt: new Date(),
      })
      .where(eq(reactionSettings.chatId, dbChatId));

    await db.insert(analyticsEvents).values({
      chatId: dbChatId,
      eventType: 'reaction_sent',
      dataSource: 'telegram_api',
      metricValue: 1,
      metadata: { emoji, messageId },
      expiresAt: new Date(Date.now() + 90 * 86400 * 1000),
    });

    return { applied: true, emoji };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn('reactions', 'setMessageReaction failed', { chatId: dbChatId, error: msg });
    await db
      .update(reactionSettings)
      .set({ lastError: msg, updatedAt: new Date() })
      .where(eq(reactionSettings.chatId, dbChatId));
    return { applied: false, error: msg };
  }
}
