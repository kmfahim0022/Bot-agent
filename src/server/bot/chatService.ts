import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  allowedDomains,
  blockedDomains,
  chatAdministrators,
  chatOwners,
  chatSettings,
  moderationRules,
  reactionSettings,
  securityEvents,
  telegramChats,
  translationSettings,
} from '../../db/schema.ts';
import { logger } from '../utils/logger.ts';

export interface InitializeChatInput {
  botRecordId?: number | null;
  telegramChatId: string;
  title: string;
  username?: string | null;
  chatType: 'group' | 'supergroup' | 'channel';
  botStatus?: string;
  botPermissions?: Record<string, boolean>;
  memberCount?: number | null;
  ownerUserId?: number;
  ownerTelegramUserId?: string;
  ownerTelegramUsername?: string;
}

export async function initializeOrSyncChat(input: InitializeChatInput) {
  return db.transaction(async (tx) => {
    const existing = await tx
      .select()
      .from(telegramChats)
      .where(eq(telegramChats.telegramChatId, input.telegramChatId))
      .limit(1);

    let chat = existing[0];
    if (!chat) {
      const inserted = await tx
        .insert(telegramChats)
        .values({
          botRecordId: input.botRecordId ?? null,
          telegramChatId: input.telegramChatId,
          title: input.title,
          username: input.username ?? null,
          chatType: input.chatType,
          status: input.botStatus === 'left' || input.botStatus === 'kicked' ? 'disconnected' : 'active',
          botStatus: input.botStatus ?? 'member',
          botPermissions: input.botPermissions ?? {},
          memberCount: input.memberCount ?? null,
          lastSyncedAt: new Date(),
        })
        .returning();
      chat = inserted[0];

      // Initialize independent default configurations for every child table
      await tx.insert(chatSettings).values({ chatId: chat.id }).onConflictDoNothing();
      await tx.insert(moderationRules).values({ chatId: chat.id }).onConflictDoNothing();
      await tx.insert(translationSettings).values({ chatId: chat.id }).onConflictDoNothing();
      await tx.insert(reactionSettings).values({ chatId: chat.id }).onConflictDoNothing();
    } else {
      const updated = await tx
        .update(telegramChats)
        .set({
          ...(input.botRecordId !== undefined ? { botRecordId: input.botRecordId } : {}),
          title: input.title || chat.title,
          username: input.username !== undefined ? input.username : chat.username,
          chatType: input.chatType || chat.chatType,
          botStatus: input.botStatus ?? chat.botStatus,
          status:
            input.botStatus === 'left' || input.botStatus === 'kicked'
              ? 'disconnected'
              : chat.status === 'disconnected' && input.botStatus
                ? 'active'
                : chat.status,
          botPermissions: input.botPermissions ?? chat.botPermissions,
          memberCount: input.memberCount !== undefined ? input.memberCount : chat.memberCount,
          lastSyncedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(telegramChats.id, chat.id))
        .returning();
      chat = updated[0];

      // Guarantee config rows exist
      await tx.insert(chatSettings).values({ chatId: chat.id }).onConflictDoNothing();
      await tx.insert(moderationRules).values({ chatId: chat.id }).onConflictDoNothing();
      await tx.insert(translationSettings).values({ chatId: chat.id }).onConflictDoNothing();
      await tx.insert(reactionSettings).values({ chatId: chat.id }).onConflictDoNothing();
    }

    if (input.ownerUserId) {
      await tx
        .insert(chatOwners)
        .values({
          chatId: chat.id,
          userId: input.ownerUserId,
          telegramUserId: input.ownerTelegramUserId ?? null,
          telegramUsername: input.ownerTelegramUsername ?? null,
          isPrimary: true,
        })
        .onConflictDoNothing();
    }

    return chat;
  });
}

export async function getChatModerationContext(dbChatId: number) {
  const [settingsRows, rulesRows, blockedRows, allowedRows] = await Promise.all([
    db.select().from(chatSettings).where(eq(chatSettings.chatId, dbChatId)).limit(1),
    db.select().from(moderationRules).where(eq(moderationRules.chatId, dbChatId)).limit(1),
    db.select({ domain: blockedDomains.domain }).from(blockedDomains).where(eq(blockedDomains.chatId, dbChatId)),
    db.select({ domain: allowedDomains.domain }).from(allowedDomains).where(eq(allowedDomains.chatId, dbChatId)),
  ]);

  return {
    settings: settingsRows[0],
    rules: rulesRows[0],
    blockedDomains: blockedRows.map((r) => r.domain),
    allowedDomains: allowedRows.map((r) => r.domain),
  };
}

export async function recordSecurityEvent(params: {
  chatId?: number | null;
  eventType: string;
  severity?: 'info' | 'warning' | 'critical';
  actorTelegramId?: string | null;
  description: string;
}) {
  try {
    await db.insert(securityEvents).values({
      chatId: params.chatId ?? null,
      eventType: params.eventType,
      severity: params.severity ?? 'warning',
      actorTelegramId: params.actorTelegramId ?? null,
      description: params.description,
      expiresAt: new Date(Date.now() + 90 * 86400 * 1000),
    });
  } catch (err) {
    logger.error('security', 'Failed to record security event', { error: String(err) });
  }
}

export async function syncTelegramAdminStatus(params: {
  chatId: number;
  telegramUserId: string;
  telegramUsername?: string | null;
  isAdmin: boolean;
}) {
  if (params.isAdmin) {
    await db
      .insert(chatAdministrators)
      .values({
        chatId: params.chatId,
        telegramUserId: params.telegramUserId,
        telegramUsername: params.telegramUsername ?? null,
        roleName: 'admin',
        isTelegramAdmin: true,
      })
      .onConflictDoUpdate({
        target: [chatAdministrators.chatId, chatAdministrators.telegramUserId],
        set: {
          telegramUsername: params.telegramUsername ?? null,
          isTelegramAdmin: true,
        },
      });
  } else {
    await db
      .update(chatAdministrators)
      .set({ isTelegramAdmin: false })
      .where(
        and(
          eq(chatAdministrators.chatId, params.chatId),
          eq(chatAdministrators.telegramUserId, params.telegramUserId),
        ),
      );
  }
}
