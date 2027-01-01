import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  analyticsEvents,
  moderationEvents,
  reactionSettings,
  telegramChats,
  translationHistory,
} from '../../db/schema.ts';

export interface AnalyticsSummary {
  timeframe: 'daily' | 'weekly' | 'monthly';
  telegramReported: {
    totalMembersObserved: number;
    chatsWithMemberData: number;
    note: string;
  };
  localComputed: {
    totalModerationActions: number;
    warnings: number;
    mutes: number;
    bans: number;
    spamDetections: number;
    translationsCount: number;
    reactionsSent: number;
  };
  dailySeries: Array<{
    date: string;
    moderation: number;
    spam: number;
    translations: number;
  }>;
}

function getCutoffDate(timeframe: 'daily' | 'weekly' | 'monthly'): Date {
  const now = Date.now();
  if (timeframe === 'daily') return new Date(now - 24 * 3600 * 1000);
  if (timeframe === 'weekly') return new Date(now - 7 * 86400 * 1000);
  return new Date(now - 30 * 86400 * 1000);
}

export async function getAnalyticsSummaryForChats(
  chatIds: number[],
  timeframe: 'daily' | 'weekly' | 'monthly' = 'weekly',
): Promise<AnalyticsSummary> {
  if (chatIds.length === 0) {
    return {
      timeframe,
      telegramReported: {
        totalMembersObserved: 0,
        chatsWithMemberData: 0,
        note: 'Genuine Telegram getChatMemberCount metrics only appear for registered active chats.',
      },
      localComputed: {
        totalModerationActions: 0,
        warnings: 0,
        mutes: 0,
        bans: 0,
        spamDetections: 0,
        translationsCount: 0,
        reactionsSent: 0,
      },
      dailySeries: [],
    };
  }

  const cutoff = getCutoffDate(timeframe);

  const chats = await db
    .select({ memberCount: telegramChats.memberCount })
    .from(telegramChats)
    .where(inArray(telegramChats.id, chatIds));

  const totalMembersObserved = chats.reduce((acc, c) => acc + (c.memberCount ?? 0), 0);
  const chatsWithMemberData = chats.filter((c) => c.memberCount !== null).length;

  const modRows = await db
    .select({
      action: moderationEvents.action,
      category: moderationEvents.category,
      createdAt: moderationEvents.createdAt,
    })
    .from(moderationEvents)
    .where(and(inArray(moderationEvents.chatId, chatIds), gte(moderationEvents.createdAt, cutoff)))
    .orderBy(desc(moderationEvents.createdAt));

  const transRows = await db
    .select({ createdAt: translationHistory.createdAt })
    .from(translationHistory)
    .where(and(inArray(translationHistory.chatId, chatIds), gte(translationHistory.createdAt, cutoff)));

  const reactionRows = await db
    .select({ totalReactionsSent: reactionSettings.totalReactionsSent })
    .from(reactionSettings)
    .where(inArray(reactionSettings.chatId, chatIds));

  const reactionsFromEvents = await db
    .select({ total: sql<number>`coalesce(sum(${analyticsEvents.metricValue}), 0)` })
    .from(analyticsEvents)
    .where(
      and(
        inArray(analyticsEvents.chatId, chatIds),
        eq(analyticsEvents.eventType, 'reaction_sent'),
        gte(analyticsEvents.createdAt, cutoff),
      ),
    );

  const warnings = modRows.filter((r) => r.action === 'warn').length;
  const mutes = modRows.filter((r) => r.action === 'mute').length;
  const bans = modRows.filter((r) => r.action === 'ban').length;
  const spamDetections = modRows.filter((r) => r.category === 'spam' || r.category === 'flood').length;
  const reactionsSent = Number(reactionsFromEvents[0]?.total ?? 0) || reactionRows.reduce((a, r) => a + r.totalReactionsSent, 0);

  // Group into daily buckets
  const bucketMap = new Map<string, { moderation: number; spam: number; translations: number }>();
  const days = timeframe === 'daily' ? 1 : timeframe === 'weekly' ? 7 : 14;
  for (let i = days - 1; i >= 0; i--) {
    const key = new Date(Date.now() - i * 86400 * 1000).toISOString().slice(0, 10);
    bucketMap.set(key, { moderation: 0, spam: 0, translations: 0 });
  }

  for (const r of modRows) {
    const day = r.createdAt.toISOString().slice(0, 10);
    const bucket = bucketMap.get(day);
    if (bucket) {
      bucket.moderation += 1;
      if (r.category === 'spam' || r.category === 'flood') bucket.spam += 1;
    }
  }
  for (const t of transRows) {
    const day = t.createdAt.toISOString().slice(0, 10);
    const bucket = bucketMap.get(day);
    if (bucket) bucket.translations += 1;
  }

  return {
    timeframe,
    telegramReported: {
      totalMembersObserved,
      chatsWithMemberData,
      note: 'Derived strictly from Telegram getChatMemberCount API responses (never simulated).',
    },
    localComputed: {
      totalModerationActions: modRows.length,
      warnings,
      mutes,
      bans,
      spamDetections,
      translationsCount: transRows.length,
      reactionsSent,
    },
    dailySeries: Array.from(bucketMap.entries()).map(([date, counts]) => ({ date, ...counts })),
  };
}

function escapeCsvCell(val: unknown): string {
  const str = String(val ?? '');
  // Neutralize CSV formula injection (=, +, -, @, tab, CR)
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildAnalyticsCsv(summary: AnalyticsSummary): string {
  const lines = [
    'section,metric,value,data_source',
    `telegram_reported,total_members_observed,${escapeCsvCell(summary.telegramReported.totalMembersObserved)},telegram_api`,
    `telegram_reported,chats_with_member_data,${escapeCsvCell(summary.telegramReported.chatsWithMemberData)},telegram_api`,
    `local_computed,total_moderation_actions,${escapeCsvCell(summary.localComputed.totalModerationActions)},local_computed`,
    `local_computed,warnings,${escapeCsvCell(summary.localComputed.warnings)},local_computed`,
    `local_computed,mutes,${escapeCsvCell(summary.localComputed.mutes)},local_computed`,
    `local_computed,bans,${escapeCsvCell(summary.localComputed.bans)},local_computed`,
    `local_computed,spam_detections,${escapeCsvCell(summary.localComputed.spamDetections)},local_computed`,
    `local_computed,translations_count,${escapeCsvCell(summary.localComputed.translationsCount)},local_computed`,
    `local_computed,reactions_sent,${escapeCsvCell(summary.localComputed.reactionsSent)},telegram_api`,
    '',
    'date,moderation_events,spam_detections,translations',
    ...summary.dailySeries.map(
      (d) => `${escapeCsvCell(d.date)},${d.moderation},${d.spam},${d.translations}`,
    ),
  ];
  return lines.join('\n');
}
