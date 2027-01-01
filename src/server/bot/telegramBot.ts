import { Telegraf, Markup, type Context } from 'telegraf';
import type { Update } from 'telegraf/types';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import {
  auditLogs,
  chatOwners,
  chatSettings,
  moderationEvents,
  moderationRules,
  telegramChats,
  translationSettings,
  userRestrictions,
  users,
  userWarnings,
} from '../../db/schema.ts';
import { classifyMessageWithAi } from '../engines/aiEngine.ts';
import { evaluateMessageModeration } from '../engines/moderationEngine.ts';
import { applyAutomaticReaction } from '../engines/reactionEngine.ts';
import { normalizeLanguageInput, SUPPORTED_LANGUAGES, translateChatText } from '../engines/translationEngine.ts';
import { logger } from '../utils/logger.ts';
import { withExponentialBackoff } from '../utils/retry.ts';
import { getChatModerationContext, initializeOrSyncChat, recordSecurityEvent } from './chatService.ts';

let botInstance: Telegraf | null = null;
let botUsernameCache: string | null = process.env['TELEGRAM_BOT_USERNAME'] || null;
const botRecordPool = new Map<number, Telegraf>();

// Duplicate update prevention ring buffer (stores last 1000 update IDs)
const processedUpdates = new Set<number>();
const updateQueue: number[] = [];

export function markUpdateProcessed(updateId: number): boolean {
  if (processedUpdates.has(updateId)) return false;
  processedUpdates.add(updateId);
  updateQueue.push(updateId);
  if (updateQueue.length > 1000) {
    const oldest = updateQueue.shift();
    if (oldest !== undefined) processedUpdates.delete(oldest);
  }
  return true;
}

export function getBotInstance(): Telegraf | null {
  return botInstance;
}

export function getBotUsername(): string | null {
  return botUsernameCache;
}

function extractPermissionsFromMember(member: Record<string, unknown>): Record<string, boolean> {
  return {
    can_manage_chat: Boolean(member['can_manage_chat']),
    can_delete_messages: Boolean(member['can_delete_messages']),
    can_restrict_members: Boolean(member['can_restrict_members']),
    can_promote_members: Boolean(member['can_promote_members']),
    can_change_info: Boolean(member['can_change_info']),
    can_invite_users: Boolean(member['can_invite_users']),
    can_pin_messages: Boolean(member['can_pin_messages']),
    can_post_messages: Boolean(member['can_post_messages']),
    can_edit_messages: Boolean(member['can_edit_messages']),
  };
}

async function isTelegramUserAdminOrCreator(ctx: Context, telegramUserId: number): Promise<{
  isAdmin: boolean;
  isCreator: boolean;
  status: string;
}> {
  if (!ctx.chat) return { isAdmin: false, isCreator: false, status: 'left' };
  try {
    const member = await ctx.telegram.getChatMember(ctx.chat.id, telegramUserId);
    const isCreator = member.status === 'creator';
    const isAdmin = isCreator || member.status === 'administrator';
    return { isAdmin, isCreator, status: member.status };
  } catch (err) {
    logger.warn('bot', 'Failed to verify Telegram admin status', { error: String(err) });
    return { isAdmin: false, isCreator: false, status: 'unknown' };
  }
}

async function getBotPermissionsInChat(ctx: Context): Promise<{
  isAdmin: boolean;
  permissions: Record<string, boolean>;
}> {
  if (!ctx.chat) return { isAdmin: false, permissions: {} };
  try {
    const me = await ctx.telegram.getMe();
    const botMember = await ctx.telegram.getChatMember(ctx.chat.id, me.id);
    if (botMember.status !== 'administrator') {
      return { isAdmin: false, permissions: {} };
    }
    return {
      isAdmin: true,
      permissions: extractPermissionsFromMember(botMember as unknown as Record<string, unknown>),
    };
  } catch {
    return { isAdmin: false, permissions: {} };
  }
}

async function ensureChatRegistered(ctx: Context, botRecordId?: number) {
  if (!ctx.chat || ctx.chat.type === 'private') return null;
  const tgChatId = String(ctx.chat.id);
  const title = 'title' in ctx.chat ? ctx.chat.title : 'Telegram Chat';
  const username = 'username' in ctx.chat ? ctx.chat.username ?? null : null;
  const chatType = (ctx.chat.type === 'channel' ? 'channel' : ctx.chat.type === 'supergroup' ? 'supergroup' : 'group') as
    | 'group'
    | 'supergroup'
    | 'channel';

  let memberCount: number | null = null;
  try {
    memberCount = await ctx.telegram.getChatMembersCount(ctx.chat.id);
  } catch {
    // Ignore if unavailable
  }
  const botInfo = await getBotPermissionsInChat(ctx);

  return initializeOrSyncChat({
    botRecordId,
    telegramChatId: tgChatId,
    title,
    username,
    chatType,
    botStatus: botInfo.isAdmin ? 'administrator' : 'member',
    botPermissions: botInfo.permissions,
    memberCount,
  });
}

async function applyWarningAndEscalation(params: {
  ctx: Context;
  dbChatId: number;
  telegramChatId: string;
  targetUserId: string;
  targetUsername?: string;
  reason: string;
  issuedBy: string;
  category: string;
}) {
  const ctxRules = await getChatModerationContext(params.dbChatId);
  const retentionDays = ctxRules.settings?.dataRetentionDays ?? 30;
  const expiresAt = new Date(Date.now() + retentionDays * 86400 * 1000);

  await db.insert(userWarnings).values({
    chatId: params.dbChatId,
    telegramUserId: params.targetUserId,
    telegramUsername: params.targetUsername ?? null,
    reason: params.reason,
    issuedBy: params.issuedBy,
    active: true,
    expiresAt,
  });

  await db.insert(moderationEvents).values({
    chatId: params.dbChatId,
    telegramUserId: params.targetUserId,
    telegramUsername: params.targetUsername ?? null,
    action: 'warn',
    reason: params.reason,
    category: params.category,
    severity: 'medium',
    confidence: 100,
    reviewStatus: 'auto_applied',
    expiresAt,
  });

  const activeWarnings = await db
    .select()
    .from(userWarnings)
    .where(
      and(
        eq(userWarnings.chatId, params.dbChatId),
        eq(userWarnings.telegramUserId, params.targetUserId),
        eq(userWarnings.active, true),
      ),
    );

  const count = activeWarnings.length;
  const rules = ctxRules.rules;

  if (rules && count >= rules.warnThresholdForBan) {
    const botPerm = await getBotPermissionsInChat(params.ctx);
    if (botPerm.permissions['can_restrict_members']) {
      const untilDate = Math.floor(Date.now() / 1000) + rules.banDurationMinutes * 60;
      await params.ctx.telegram.banChatMember(params.telegramChatId, Number(params.targetUserId), untilDate);
      await db.insert(userRestrictions).values({
        chatId: params.dbChatId,
        telegramUserId: params.targetUserId,
        telegramUsername: params.targetUsername ?? null,
        restrictionType: 'ban',
        reason: `Exceeded warning threshold (${count}/${rules.warnThresholdForBan})`,
        isPermanent: false,
        expiresAt: new Date(untilDate * 1000),
        active: true,
      });
      await db.insert(moderationEvents).values({
        chatId: params.dbChatId,
        telegramUserId: params.targetUserId,
        telegramUsername: params.targetUsername ?? null,
        action: 'ban',
        reason: `Temporary ban (${rules.banDurationMinutes}m) after ${count} warnings`,
        category: params.category,
        severity: 'high',
        expiresAt,
      });
      return { count, escalated: 'ban' as const };
    }
  } else if (rules && count >= rules.warnThresholdForMute) {
    const botPerm = await getBotPermissionsInChat(params.ctx);
    if (botPerm.permissions['can_restrict_members']) {
      const untilDate = Math.floor(Date.now() / 1000) + rules.muteDurationMinutes * 60;
      await params.ctx.telegram.restrictChatMember(params.telegramChatId, Number(params.targetUserId), {
        until_date: untilDate,
        permissions: { can_send_messages: false },
      });
      await db.insert(userRestrictions).values({
        chatId: params.dbChatId,
        telegramUserId: params.targetUserId,
        telegramUsername: params.targetUsername ?? null,
        restrictionType: 'mute',
        reason: `Exceeded warning threshold (${count}/${rules.warnThresholdForMute})`,
        isPermanent: false,
        expiresAt: new Date(untilDate * 1000),
        active: true,
      });
      await db.insert(moderationEvents).values({
        chatId: params.dbChatId,
        telegramUserId: params.targetUserId,
        telegramUsername: params.targetUsername ?? null,
        action: 'mute',
        reason: `Temporary mute (${rules.muteDurationMinutes}m) after ${count} warnings`,
        category: params.category,
        severity: 'medium',
        expiresAt,
      });
      return { count, escalated: 'mute' as const };
    }
  }

  return { count, escalated: null };
}

export function createTelegramBot(
  token: string,
  botRecordId?: number,
  options?: { skipMemoryDedup?: boolean },
): Telegraf {
  const bot = new Telegraf(token);

  // Deduplicate incoming updates when invoked outside the persistent DB queue
  if (!options?.skipMemoryDedup) {
    bot.use(async (ctx, next) => {
      if (ctx.update?.update_id !== undefined && !markUpdateProcessed(ctx.update.update_id)) {
        logger.debug('bot', 'Skipped duplicate update', { updateId: ctx.update.update_id });
        return;
      }
      await next();
    });
  }

  // /start - Public onboarding & account linking
  bot.start(async (ctx) => {
    const appUrl = process.env['APP_URL'] || 'https://localhost:3000';
    const payload = ctx.startPayload?.trim();

    if (payload && payload.startsWith('link_') && ctx.from) {
      const uid = payload.slice('link_'.length);
      const userRows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
      if (userRows.length > 0) {
        await db
          .update(users)
          .set({
            telegramUserId: String(ctx.from.id),
            telegramUsername: ctx.from.username ?? null,
            updatedAt: new Date(),
          })
          .where(eq(users.id, userRows[0].id));
        await ctx.reply(
          `Your Telegram account (@${ctx.from.username || ctx.from.id}) is now linked to AFX GUARD.`,
        );
        return;
      }
    }

    const botUser = botUsernameCache || (await ctx.telegram.getMe().then((m) => m.username).catch(() => ''));
    if (botUser) botUsernameCache = botUser;

    const buttons = [];
    if (botUser) {
      buttons.push([Markup.button.url('Add AFX GUARD to Group', `https://t.me/${botUser}?startgroup=true`)]);
      buttons.push([Markup.button.url('Add AFX GUARD to Channel', `https://t.me/${botUser}?startchannel=true`)]);
    }
    if (appUrl.startsWith('https://')) {
      buttons.push([Markup.button.url('Open Web Dashboard', appUrl)]);
    }

    await ctx.reply(
      `AFX GUARD Security & Management Platform\n\nAdd this bot as an administrator to your Telegram groups or channels. Configurations initialize automatically per chat.\n\nDashboard: ${appUrl}`,
      buttons.length > 0 ? Markup.inlineKeyboard(buttons) : undefined,
    );
  });

  bot.command('help', async (ctx) => {
    await ctx.reply(
      [
        'AFX GUARD Commands:',
        '/start - Onboarding & add bot to group/channel',
        '/dashboard - Dashboard link & chat ID',
        '/settings - View chat settings & bot permissions',
        '/rules - Display group rules',
        '/stats - View chat member & moderation stats',
        '/language <code> - Set language (e.g. /language en, bn, es, ar)',
        '/translate <lang> <text> - Translate text or replied message',
        '/report [reason] - Report a replied message to moderators',
        '/warn [reason] - Warn replied user (Admin)',
        '/mute [minutes] - Mute replied user (Admin)',
        '/unmute - Unmute replied user (Admin)',
        '/ban [minutes] - Ban replied user (Admin)',
        '/unban <user_id> - Unban user (Admin)',
        '/logs - Recent moderation logs (Admin)',
        '/backup - Export chat configuration summary (Owner)',
      ].join('\n'),
    );
  });

  bot.command('dashboard', async (ctx) => {
    const appUrl = process.env['APP_URL'] || 'http://localhost:3000';
    const chat = await ensureChatRegistered(ctx, botRecordId);
    const idLine = chat ? `\nChat ID: ${chat.telegramChatId} (DB #${chat.id})` : '';
    await ctx.reply(`AFX GUARD Control Panel: ${appUrl}${idLine}`);
  });

  bot.command('rules', async (ctx) => {
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) {
      await ctx.reply('Run /rules inside a group to display its community rules.');
      return;
    }
    const { settings } = await getChatModerationContext(chat.id);
    await ctx.reply(`Community Rules for ${chat.title}:\n\n${settings?.rulesText || 'No rules configured yet.'}`);
  });

  bot.command('settings', async (ctx) => {
    if (!ctx.chat || ctx.chat.type === 'private' || !ctx.from) {
      await ctx.reply('Run /settings inside a managed group.');
      return;
    }
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isAdmin) {
      await ctx.reply('Only Telegram administrators can inspect chat settings.');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    const { settings, rules } = await getChatModerationContext(chat.id);
    const botPerm = await getBotPermissionsInChat(ctx);

    const missing: string[] = [];
    if (!botPerm.permissions['can_delete_messages']) missing.push('Delete Messages');
    if (!botPerm.permissions['can_restrict_members']) missing.push('Ban/Restrict Users');

    await ctx.reply(
      [
        `Settings for ${chat.title}`,
        `Bot Admin: ${botPerm.isAdmin ? 'Yes' : 'No'}`,
        missing.length > 0 ? `Missing Permissions: ${missing.join(', ')}` : 'Required Permissions: Granted',
        `Anti-Spam: ${rules?.antiSpamEnabled ? 'Enabled' : 'Disabled'}`,
        `Link Protection: ${rules?.linkProtectionEnabled ? 'Enabled' : 'Disabled'}`,
        `Violence Filter: ${rules?.violenceFilterEnabled ? 'Enabled' : 'Disabled'}`,
        `Emergency Lockdown: ${settings?.emergencyLockdown ? 'ACTIVE' : 'Inactive'}`,
      ].join('\n'),
    );
  });

  bot.command('language', async (ctx) => {
    const arg = ctx.message.text.split(/\s+/).slice(1).join(' ').trim();
    if (!arg) {
      const codes = SUPPORTED_LANGUAGES.map((l) => `${l.code} (${l.name})`).join(', ');
      await ctx.reply(`Specify a target language code or name (e.g. /language bn or /language it).\nPopular: ${codes}\nOther ISO language codes are also supported.`);
      return;
    }

    let resolvedLang: { code: string; name: string };
    try {
      resolvedLang = normalizeLanguageInput(arg);
    } catch (err) {
      const codes = SUPPORTED_LANGUAGES.map((l) => `${l.code} (${l.name})`).join(', ');
      await ctx.reply(`${err instanceof Error ? err.message : 'Invalid language.'}\nPopular: ${codes}`);
      return;
    }

    if (ctx.chat.type === 'private' && ctx.from) {
      await db
        .update(users)
        .set({ preferredLanguage: resolvedLang.code, updatedAt: new Date() })
        .where(eq(users.telegramUserId, String(ctx.from.id)));
      await ctx.reply(`Your personal preferred language is now ${resolvedLang.name} (${resolvedLang.code}).`);
      return;
    }

    if (!ctx.from) return;
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isAdmin) {
      await ctx.reply('Only group administrators can change the chat default translation language.');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    await db
      .update(translationSettings)
      .set({ provider: 'gemini', targetLanguage: resolvedLang.code, updatedAt: new Date() })
      .where(eq(translationSettings.chatId, chat.id));
    await ctx.reply(`Chat translation target language set to ${resolvedLang.name} (${resolvedLang.code}).`);
  });

  bot.command('translate', async (ctx) => {
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) {
      await ctx.reply('Use /translate inside a registered group.');
      return;
    }
    const parts = ctx.message.text.trim().split(/\s+/);
    const maybeLang = parts[1]?.toLowerCase() || '';
    const isPresetLang = SUPPORTED_LANGUAGES.some((l) => l.code === maybeLang);
    const isIsoLikeCode = /^[a-z]{2}(-[a-z]{2,4})?$/.test(maybeLang);
    const replyMsg = 'reply_to_message' in ctx.message ? ctx.message.reply_to_message : undefined;
    const replyText = replyMsg && 'text' in replyMsg ? replyMsg.text : '';
    const useLangArg = isPresetLang || (isIsoLikeCode && (parts.length > 2 || Boolean(replyText)));
    const inlineText = useLangArg ? parts.slice(2).join(' ') : parts.slice(1).join(' ');
    const textToTranslate = (inlineText || replyText).trim();

    if (!textToTranslate) {
      await ctx.reply('Reply to a message with /translate [lang] or pass text: /translate es Hello world');
      return;
    }

    try {
      const result = await translateChatText({
        chatId: chat.id,
        text: textToTranslate,
        targetLanguage: useLangArg ? maybeLang : undefined,
      });
      await ctx.reply(result.formattedOutput);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Translation failed';
      await ctx.reply(`Translation unavailable: ${msg}`);
    }
  });

  bot.command('stats', async (ctx) => {
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    const events = await db
      .select()
      .from(moderationEvents)
      .where(eq(moderationEvents.chatId, chat.id));

    await ctx.reply(
      [
        `Statistics for ${chat.title}`,
        `Telegram Member Count (API): ${chat.memberCount ?? 'Unavailable'}`,
        `Local Moderation Events Logged: ${events.length}`,
        `Warnings: ${events.filter((e) => e.action === 'warn').length}`,
        `Mutes: ${events.filter((e) => e.action === 'mute').length}`,
        `Bans: ${events.filter((e) => e.action === 'ban').length}`,
      ].join('\n'),
    );
  });

  bot.command('report', async (ctx) => {
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat || !ctx.from) return;
    const replyMsg = 'reply_to_message' in ctx.message ? ctx.message.reply_to_message : undefined;
    if (!replyMsg || !replyMsg.from) {
      await ctx.reply('Reply to a message with /report [reason] to flag it for moderators.');
      return;
    }
    const reason = ctx.message.text.replace(/^\/report\S*\s*/i, '').trim() || 'Member report';
    const excerpt = 'text' in replyMsg ? replyMsg.text.slice(0, 300) : '[non-text message]';

    await db.insert(moderationEvents).values({
      chatId: chat.id,
      telegramUserId: String(replyMsg.from.id),
      telegramUsername: replyMsg.from.username ?? null,
      messageId: String(replyMsg.message_id),
      action: 'review_queued',
      reason,
      category: 'report',
      severity: 'medium',
      confidence: 100,
      reviewStatus: 'pending_review',
      evidenceExcerpt: excerpt,
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });

    await ctx.reply('Report submitted to AFX GUARD moderator review queue.');
  });

  bot.command('warn', async (ctx) => {
    if (!ctx.from || ctx.chat.type === 'private') return;
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isAdmin) {
      await ctx.reply('Permission denied: Telegram administrator privileges required.');
      return;
    }
    const replyMsg = 'reply_to_message' in ctx.message ? ctx.message.reply_to_message : undefined;
    if (!replyMsg || !replyMsg.from) {
      await ctx.reply('Reply to a user message with /warn [reason].');
      return;
    }
    const targetAdmin = await isTelegramUserAdminOrCreator(ctx, replyMsg.from.id);
    if (targetAdmin.isCreator || targetAdmin.isAdmin) {
      await ctx.reply('Security rule: Cannot warn chat owner or administrators.');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    const reason = ctx.message.text.replace(/^\/warn\S*\s*/i, '').trim() || 'Rule violation';

    const outcome = await applyWarningAndEscalation({
      ctx,
      dbChatId: chat.id,
      telegramChatId: chat.telegramChatId,
      targetUserId: String(replyMsg.from.id),
      targetUsername: replyMsg.from.username,
      reason,
      issuedBy: `tg:${ctx.from.id}`,
      category: 'manual',
    });

    await ctx.reply(
      `Warning issued to @${replyMsg.from.username || replyMsg.from.id} (Total: ${outcome.count})${
        outcome.escalated ? ` — Escalated to automatic ${outcome.escalated}.` : ''
      }`,
    );
  });

  bot.command('mute', async (ctx) => {
    if (!ctx.from || ctx.chat.type === 'private') return;
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isAdmin) {
      await ctx.reply('Permission denied: Telegram administrator privileges required.');
      return;
    }
    const botPerm = await getBotPermissionsInChat(ctx);
    if (!botPerm.permissions['can_restrict_members']) {
      await ctx.reply('Missing Telegram bot permission: Restrict Members.');
      return;
    }
    const replyMsg = 'reply_to_message' in ctx.message ? ctx.message.reply_to_message : undefined;
    if (!replyMsg || !replyMsg.from) {
      await ctx.reply('Reply to a user message with /mute [minutes].');
      return;
    }
    const targetAdmin = await isTelegramUserAdminOrCreator(ctx, replyMsg.from.id);
    if (targetAdmin.isCreator) {
      await ctx.reply('Security rule: Cannot restrict the chat owner.');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    const minutes = Math.max(1, Math.min(43200, Number(ctx.message.text.split(/\s+/)[1]) || 60));
    const untilDate = Math.floor(Date.now() / 1000) + minutes * 60;

    await ctx.telegram.restrictChatMember(ctx.chat.id, replyMsg.from.id, {
      until_date: untilDate,
      permissions: { can_send_messages: false },
    });
    await db.insert(userRestrictions).values({
      chatId: chat.id,
      telegramUserId: String(replyMsg.from.id),
      telegramUsername: replyMsg.from.username ?? null,
      restrictionType: 'mute',
      reason: `Muted by admin for ${minutes}m`,
      isPermanent: false,
      expiresAt: new Date(untilDate * 1000),
      active: true,
    });
    await db.insert(moderationEvents).values({
      chatId: chat.id,
      telegramUserId: String(replyMsg.from.id),
      telegramUsername: replyMsg.from.username ?? null,
      action: 'mute',
      reason: `Muted for ${minutes} minutes`,
      category: 'manual',
      severity: 'medium',
      expiresAt: new Date(Date.now() + 30 * 86400 * 1000),
    });

    await ctx.reply(`Muted @${replyMsg.from.username || replyMsg.from.id} for ${minutes} minutes.`);
  });

  bot.command('unmute', async (ctx) => {
    if (!ctx.from || ctx.chat.type === 'private') return;
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isAdmin) {
      await ctx.reply('Permission denied: Telegram administrator privileges required.');
      return;
    }
    const botPerm = await getBotPermissionsInChat(ctx);
    if (!botPerm.permissions['can_restrict_members']) {
      await ctx.reply('Missing Telegram bot permission: Restrict Members.');
      return;
    }
    const replyMsg = 'reply_to_message' in ctx.message ? ctx.message.reply_to_message : undefined;
    if (!replyMsg || !replyMsg.from) {
      await ctx.reply('Reply to a user message with /unmute.');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;

    await ctx.telegram.restrictChatMember(ctx.chat.id, replyMsg.from.id, {
      permissions: {
        can_send_messages: true,
        can_send_audios: true,
        can_send_documents: true,
        can_send_photos: true,
        can_send_videos: true,
        can_send_other_messages: true,
      },
    });
    await db
      .update(userRestrictions)
      .set({ active: false, liftedAt: new Date() })
      .where(
        and(
          eq(userRestrictions.chatId, chat.id),
          eq(userRestrictions.telegramUserId, String(replyMsg.from.id)),
          eq(userRestrictions.active, true),
        ),
      );
    await db.insert(moderationEvents).values({
      chatId: chat.id,
      telegramUserId: String(replyMsg.from.id),
      telegramUsername: replyMsg.from.username ?? null,
      action: 'unmute',
      reason: 'Unmuted by administrator',
      category: 'manual',
      severity: 'low',
    });

    await ctx.reply(`Unmuted @${replyMsg.from.username || replyMsg.from.id}.`);
  });

  bot.command('ban', async (ctx) => {
    if (!ctx.from || ctx.chat.type === 'private') return;
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isAdmin) {
      await ctx.reply('Permission denied: Telegram administrator privileges required.');
      return;
    }
    const botPerm = await getBotPermissionsInChat(ctx);
    if (!botPerm.permissions['can_restrict_members']) {
      await ctx.reply('Missing Telegram bot permission: Ban Users.');
      return;
    }
    const replyMsg = 'reply_to_message' in ctx.message ? ctx.message.reply_to_message : undefined;
    if (!replyMsg || !replyMsg.from) {
      await ctx.reply('Reply to a user message with /ban [minutes].');
      return;
    }
    const targetAdmin = await isTelegramUserAdminOrCreator(ctx, replyMsg.from.id);
    if (targetAdmin.isCreator || targetAdmin.isAdmin) {
      await ctx.reply('Security rule: Cannot ban chat owner or administrators.');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    const minutesArg = Number(ctx.message.text.split(/\s+/)[1]);
    const isPerm = !minutesArg || minutesArg <= 0;
    const untilDate = isPerm ? undefined : Math.floor(Date.now() / 1000) + minutesArg * 60;

    await ctx.telegram.banChatMember(ctx.chat.id, replyMsg.from.id, untilDate);
    await db.insert(userRestrictions).values({
      chatId: chat.id,
      telegramUserId: String(replyMsg.from.id),
      telegramUsername: replyMsg.from.username ?? null,
      restrictionType: 'ban',
      reason: isPerm ? 'Banned by administrator' : `Temporary ban (${minutesArg}m)`,
      isPermanent: isPerm,
      expiresAt: untilDate ? new Date(untilDate * 1000) : null,
      active: true,
    });
    await db.insert(moderationEvents).values({
      chatId: chat.id,
      telegramUserId: String(replyMsg.from.id),
      telegramUsername: replyMsg.from.username ?? null,
      action: 'ban',
      reason: isPerm ? 'Permanent ban by administrator' : `Temporary ban (${minutesArg}m)`,
      category: 'manual',
      severity: 'high',
    });

    await ctx.reply(`Banned @${replyMsg.from.username || replyMsg.from.id}.`);
  });

  bot.command('unban', async (ctx) => {
    if (!ctx.from || ctx.chat.type === 'private') return;
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isAdmin) {
      await ctx.reply('Permission denied: Telegram administrator privileges required.');
      return;
    }
    const botPerm = await getBotPermissionsInChat(ctx);
    if (!botPerm.permissions['can_restrict_members']) {
      await ctx.reply('Missing Telegram bot permission: Ban Users.');
      return;
    }
    const targetId = Number(ctx.message.text.split(/\s+/)[1]);
    if (!targetId) {
      await ctx.reply('Usage: /unban <telegram_user_id>');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    await ctx.telegram.unbanChatMember(ctx.chat.id, targetId, { only_if_banned: true });
    await db
      .update(userRestrictions)
      .set({ active: false, liftedAt: new Date() })
      .where(
        and(
          eq(userRestrictions.chatId, chat.id),
          eq(userRestrictions.telegramUserId, String(targetId)),
          eq(userRestrictions.active, true),
        ),
      );
    await db.insert(moderationEvents).values({
      chatId: chat.id,
      telegramUserId: String(targetId),
      action: 'unban',
      reason: 'Unbanned by administrator',
      category: 'manual',
      severity: 'low',
    });
    await ctx.reply(`Unbanned user ${targetId}.`);
  });

  bot.command('logs', async (ctx) => {
    if (!ctx.from || ctx.chat.type === 'private') return;
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isAdmin) {
      await ctx.reply('Permission denied: Administrators only.');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    const recent = await db
      .select()
      .from(moderationEvents)
      .where(eq(moderationEvents.chatId, chat.id))
      .orderBy(desc(moderationEvents.createdAt))
      .limit(8);

    if (recent.length === 0) {
      await ctx.reply('No moderation logs recorded yet for this chat.');
      return;
    }
    const lines = recent.map(
      (r) => `• [${r.action.toUpperCase()}] user:${r.telegramUserId} — ${r.reason}`,
    );
    await ctx.reply(`Recent AFX GUARD Logs:\n${lines.join('\n')}`);
  });

  bot.command('backup', async (ctx) => {
    if (!ctx.from || ctx.chat.type === 'private') return;
    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    if (!adminCheck.isCreator) {
      await ctx.reply('Owner authorization required: Only the chat owner can trigger /backup.');
      return;
    }
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    await db.insert(auditLogs).values({
      chatId: chat.id,
      action: 'telegram_backup_requested',
      resourceType: 'chat',
      resourceId: String(chat.id),
      details: { telegramUserId: ctx.from.id },
    });
    await ctx.reply(`Configuration snapshot recorded for ${chat.title}. Download full JSON/CSV archives in the AFX GUARD Dashboard > Database & Backup.`);
  });

  // Bot added / promoted / demoted / removed lifecycle
  bot.on('my_chat_member', async (ctx) => {
    const upd = ctx.myChatMember;
    const chat = upd.chat;
    if (chat.type === 'private') return;

    const tgChatId = String(chat.id);
    const title = 'title' in chat ? chat.title : 'Telegram Chat';
    const username = 'username' in chat ? chat.username ?? null : null;
    const chatType = (chat.type === 'channel' ? 'channel' : chat.type === 'supergroup' ? 'supergroup' : 'group') as
      | 'group'
      | 'supergroup'
      | 'channel';

    const newStatus = upd.new_chat_member.status;
    const permissions =
      newStatus === 'administrator'
        ? extractPermissionsFromMember(upd.new_chat_member as unknown as Record<string, unknown>)
        : {};

    let memberCount: number | null = null;
    if (newStatus !== 'left' && newStatus !== 'kicked') {
      try {
        memberCount = await ctx.telegram.getChatMembersCount(chat.id);
      } catch {
        // ignore
      }
    }

    const dbChat = await initializeOrSyncChat({
      botRecordId,
      telegramChatId: tgChatId,
      title,
      username,
      chatType,
      botStatus: newStatus,
      botPermissions: permissions,
      memberCount,
    });

    await recordSecurityEvent({
      chatId: dbChat.id,
      eventType: 'bot_permission_change',
      severity: newStatus === 'left' || newStatus === 'kicked' ? 'warning' : 'info',
      actorTelegramId: String(upd.from.id),
      description: `Bot status changed from ${upd.old_chat_member.status} to ${newStatus} in ${title}.`,
    });

    if (newStatus === 'administrator' && permissions['can_promote_members']) {
      await recordSecurityEvent({
        chatId: dbChat.id,
        eventType: 'bot_permission_change',
        severity: 'warning',
        actorTelegramId: String(upd.from.id),
        description: 'Security notice: Bot was granted Promote Members permission. AFX GUARD recommends keeping Promote Members disabled.',
      });
    }

    // Warn about missing essential permissions if group
    if (chatType !== 'channel' && newStatus === 'administrator') {
      const missing: string[] = [];
      if (!permissions['can_delete_messages']) missing.push('Delete Messages');
      if (!permissions['can_restrict_members']) missing.push('Ban Users');
      if (missing.length > 0) {
        try {
          await ctx.telegram.sendMessage(
            chat.id,
            `AFX GUARD is active, but missing permissions: ${missing.join(', ')}. Grant them for full moderation.`,
          );
        } catch {
          // ignore if bot cannot send messages
        }
      }
    }
  });

  // Security monitoring for admin promotion, removal, or ownership changes
  bot.on('chat_member', async (ctx) => {
    const upd = ctx.chatMember;
    const oldS = upd.old_chat_member.status;
    const newS = upd.new_chat_member.status;
    if (oldS === newS) return;

    const chatRows = await db
      .select()
      .from(telegramChats)
      .where(eq(telegramChats.telegramChatId, String(upd.chat.id)))
      .limit(1);
    const dbChatId = chatRows[0]?.id ?? null;
    const targetName = upd.new_chat_member.user.username || String(upd.new_chat_member.user.id);

    if (newS === 'creator' || oldS === 'creator') {
      await recordSecurityEvent({
        chatId: dbChatId,
        eventType: 'ownership_alert',
        severity: 'critical',
        actorTelegramId: String(upd.from.id),
        description: `Ownership status change detected involving @${targetName} (${oldS} -> ${newS}).`,
      });
    } else if (newS === 'administrator' && oldS !== 'administrator') {
      await recordSecurityEvent({
        chatId: dbChatId,
        eventType: 'admin_promoted',
        severity: 'warning',
        actorTelegramId: String(upd.from.id),
        description: `User @${targetName} was promoted to administrator by user ${upd.from.id}.`,
      });
    } else if (oldS === 'administrator' && newS !== 'administrator') {
      await recordSecurityEvent({
        chatId: dbChatId,
        eventType: 'admin_removed',
        severity: 'warning',
        actorTelegramId: String(upd.from.id),
        description: `Administrator @${targetName} was demoted/removed (${oldS} -> ${newS}).`,
      });
    }
  });

  // Welcome message, CAPTCHA, & new member restriction
  bot.on('new_chat_members', async (ctx) => {
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    const { settings } = await getChatModerationContext(chat.id);
    if (!settings) return;

    for (const member of ctx.message.new_chat_members) {
      if (member.is_bot) continue;
      const displayName = member.username ? `@${member.username}` : member.first_name;

      if (settings.captchaEnabled || settings.newMemberRestrictMinutes > 0) {
        try {
          const untilDate =
            settings.newMemberRestrictMinutes > 0
              ? Math.floor(Date.now() / 1000) + settings.newMemberRestrictMinutes * 60
              : Math.floor(Date.now() / 1000) + 600;
          await ctx.telegram.restrictChatMember(ctx.chat.id, member.id, {
            until_date: untilDate,
            permissions: { can_send_messages: false },
          });
        } catch {
          // Bot might lack restrict permission
        }
      }

      if (settings.welcomeEnabled) {
        const text = settings.welcomeMessage
          .replace(/\{user\}/gi, displayName)
          .replace(/\{chat\}/gi, chat.title);

        const keyboardRows: Array<Array<ReturnType<typeof Markup.button.url> | ReturnType<typeof Markup.button.callback>>> = [];
        if (settings.welcomeButtons.length > 0) {
          keyboardRows.push(settings.welcomeButtons.map((b) => Markup.button.url(b.text, b.url)));
        }
        if (settings.captchaEnabled) {
          keyboardRows.push([Markup.button.callback(`Verify I am human (${displayName})`, `captcha_verify:${member.id}`)]);
        }

        await ctx.reply(text, keyboardRows.length > 0 ? Markup.inlineKeyboard(keyboardRows) : undefined);
      }
    }
  });

  // CAPTCHA callback verification
  bot.action(/^captcha_verify:(\d+)$/, async (ctx) => {
    const expectedUserId = Number(ctx.match[1]);
    if (!ctx.from || ctx.from.id !== expectedUserId) {
      await ctx.answerCbQuery('This verification button belongs to another member.', { show_alert: true });
      return;
    }
    if (!ctx.chat) return;
    try {
      await ctx.telegram.restrictChatMember(ctx.chat.id, expectedUserId, {
        permissions: {
          can_send_messages: true,
          can_send_audios: true,
          can_send_documents: true,
          can_send_photos: true,
          can_send_videos: true,
          can_send_other_messages: true,
        },
      });
      await ctx.answerCbQuery('Verification complete. You may now participate.');
      await ctx.deleteMessage().catch(() => {});
    } catch {
      await ctx.answerCbQuery('Bot lacks permission to unrestrict members.', { show_alert: true });
    }
  });

  // Goodbye message
  bot.on('left_chat_member', async (ctx) => {
    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;
    const { settings } = await getChatModerationContext(chat.id);
    if (!settings?.goodbyeEnabled) return;
    const member = ctx.message.left_chat_member;
    const displayName = member.username ? `@${member.username}` : member.first_name;
    const text = settings.goodbyeMessage.replace(/\{user\}/gi, displayName).replace(/\{chat\}/gi, chat.title);
    await ctx.reply(text);
  });

  // Join request handling
  bot.on('chat_join_request', async (ctx) => {
    const req = ctx.chatJoinRequest;
    const chatRows = await db
      .select()
      .from(telegramChats)
      .where(eq(telegramChats.telegramChatId, String(req.chat.id)))
      .limit(1);
    if (chatRows.length === 0) return;
    const { settings } = await getChatModerationContext(chatRows[0].id);
    if (settings?.joinRequestAutoApprove) {
      try {
        await ctx.telegram.approveChatJoinRequest(req.chat.id, req.from.id);
      } catch (err) {
        logger.warn('bot', 'Auto-approve join request failed', { error: String(err) });
      }
    }
  });

  // Channel posts: automatic reactions + auto-translation
  bot.on('channel_post', async (ctx) => {
    const post = ctx.channelPost;
    const chatRows = await db
      .select()
      .from(telegramChats)
      .where(eq(telegramChats.telegramChatId, String(post.chat.id)))
      .limit(1);

    const dbChat =
      chatRows[0] ??
      (await initializeOrSyncChat({
        botRecordId,
        telegramChatId: String(post.chat.id),
        title: 'title' in post.chat ? post.chat.title : 'Channel',
        username: 'username' in post.chat ? post.chat.username ?? null : null,
        chatType: 'channel',
        botStatus: 'administrator',
      }));

    await applyAutomaticReaction(bot, dbChat.id, dbChat.telegramChatId, post.message_id);

    const postText = 'text' in post ? post.text : 'caption' in post ? post.caption : '';
    if (postText) {
      const tsRows = await db
        .select()
        .from(translationSettings)
        .where(eq(translationSettings.chatId, dbChat.id))
        .limit(1);
      if (tsRows[0]?.enabled && tsRows[0]?.autoTranslateChannelPosts) {
        try {
          const translated = await translateChatText({ chatId: dbChat.id, text: postText });
          await withExponentialBackoff(() =>
            ctx.telegram.sendMessage(post.chat.id, translated.formattedOutput, {
              reply_parameters: { message_id: post.message_id },
            }),
          );
        } catch (err) {
          logger.warn('bot', 'Channel post auto-translation skipped', { error: String(err) });
        }
      }
    }
  });

  // Group message moderation + optional AI check + auto-translation
  bot.on('message', async (ctx) => {
    if (!ctx.chat || ctx.chat.type === 'private' || !ctx.from || ctx.from.is_bot) return;
    const msg = ctx.message;
    const text = ('text' in msg ? msg.text : 'caption' in msg ? msg.caption : '') || '';
    if (text.startsWith('/')) return;

    const chat = await ensureChatRegistered(ctx, botRecordId);
    if (!chat) return;

    const adminCheck = await isTelegramUserAdminOrCreator(ctx, ctx.from.id);
    const { settings, rules, blockedDomains, allowedDomains } = await getChatModerationContext(chat.id);

    // Emergency lockdown check
    if (settings?.emergencyLockdown && !adminCheck.isAdmin) {
      await ctx.deleteMessage().catch(() => {});
      return;
    }

    if (rules) {
      const entities = ('entities' in msg ? msg.entities : 'caption_entities' in msg ? msg.caption_entities : []) || [];
      const isForwarded = Boolean('forward_origin' in msg && msg.forward_origin);

      const verdict = evaluateMessageModeration({
        chatKey: chat.telegramChatId,
        userId: String(ctx.from.id),
        text,
        entities,
        isForwarded,
        isAdmin: adminCheck.isAdmin,
        blockedDomains,
        allowedDomains,
        rules,
      });

      if (verdict.flagged) {
        if (verdict.shouldDeleteMessage) {
          await ctx.deleteMessage().catch(() => {});
        }
        if (verdict.needsHumanReview) {
          const retentionDays = settings?.dataRetentionDays ?? 30;
          await db.insert(moderationEvents).values({
            chatId: chat.id,
            telegramUserId: String(ctx.from.id),
            telegramUsername: ctx.from.username ?? null,
            messageId: String(msg.message_id),
            action: 'review_queued',
            reason: verdict.reason,
            category: verdict.category,
            severity: verdict.severity,
            confidence: verdict.confidence,
            reviewStatus: 'pending_review',
            evidenceExcerpt: rules.preserveEvidence ? text.slice(0, 400) : null,
            expiresAt: new Date(Date.now() + retentionDays * 86400 * 1000),
          });
        } else if (verdict.shouldWarnUser) {
          await applyWarningAndEscalation({
            ctx,
            dbChatId: chat.id,
            telegramChatId: chat.telegramChatId,
            targetUserId: String(ctx.from.id),
            targetUsername: ctx.from.username,
            reason: verdict.reason,
            issuedBy: 'afx_guard_auto',
            category: verdict.category,
          });
        }
        return;
      }
    }

    // Optional AI moderation check (never auto-perm-bans; uncertain -> human review)
    if (settings?.aiEnabled && text.length > 20 && !adminCheck.isAdmin) {
      try {
        const aiResult = await classifyMessageWithAi(text);
        if (aiResult.isSpam || aiResult.isThreat) {
          const retentionDays = settings.dataRetentionDays ?? 30;
          await db.insert(moderationEvents).values({
            chatId: chat.id,
            telegramUserId: String(ctx.from.id),
            telegramUsername: ctx.from.username ?? null,
            messageId: String(msg.message_id),
            action: 'review_queued',
            reason: `AI Flag (${aiResult.category}): ${aiResult.reasoning}`,
            category: aiResult.category,
            severity: aiResult.isThreat ? 'high' : 'medium',
            confidence: aiResult.confidence,
            reviewStatus: 'pending_review',
            evidenceExcerpt: text.slice(0, 400),
            expiresAt: new Date(Date.now() + retentionDays * 86400 * 1000),
          });
        }
      } catch (err) {
        logger.debug('bot', 'AI classification skipped', { error: String(err) });
      }
    }

    // Auto-translation in group
    const tsRows = await db
      .select()
      .from(translationSettings)
      .where(eq(translationSettings.chatId, chat.id))
      .limit(1);
    if (tsRows[0]?.enabled && tsRows[0]?.autoTranslateMessages && text.trim().length > 2) {
      try {
        const tr = await translateChatText({ chatId: chat.id, text });
        if (tr.sourceLanguage !== tr.targetLanguage) {
          await ctx.reply(tr.formattedOutput, { reply_parameters: { message_id: msg.message_id } });
        }
      } catch {
        // Silent skip if provider unavailable
      }
    }
  });

  bot.catch((err, ctx) => {
    logger.error('bot', 'Unhandled Telegraf error', {
      updateType: ctx.updateType,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  if (!botRecordId) {
    botInstance = bot;
  } else {
    botRecordPool.set(botRecordId, bot);
  }
  return bot;
}

export function evictCachedBot(botRecordId: number): void {
  botRecordPool.delete(botRecordId);
}

export function getOrCreateBotForRecord(botToken: string, botRecordId: number): Telegraf {
  return botRecordPool.get(botRecordId) ?? createTelegramBot(botToken, botRecordId, { skipMemoryDedup: true });
}

export async function dispatchQueuedTelegramUpdate(
  botToken: string | null,
  botRecordId: number | null,
  update: Update,
): Promise<void> {
  let bot: Telegraf | null = null;
  if (botRecordId && botToken) {
    bot = getOrCreateBotForRecord(botToken, botRecordId);
  } else if (botToken) {
    bot = createTelegramBot(botToken, undefined, { skipMemoryDedup: true });
  } else {
    const envToken = process.env['TELEGRAM_BOT_TOKEN']?.trim();
    bot = botInstance ?? (envToken ? createTelegramBot(envToken, undefined, { skipMemoryDedup: true }) : null);
  }

  if (!bot) {
    throw new Error('No active Telegram bot instance available to process update');
  }
  await bot.handleUpdate(update);
}

export async function initializeTelegramBotWebhook(appUrl?: string): Promise<{
  initialized: boolean;
  username: string | null;
  webhookUrl: string | null;
  mode: 'webhook' | 'unconfigured';
}> {
  const token = process.env['TELEGRAM_BOT_TOKEN'];
  if (!token || token.trim().length === 0) {
    logger.info('bot', 'TELEGRAM_BOT_TOKEN not set; running in dashboard/API mode until configured.');
    return { initialized: false, username: null, webhookUrl: null, mode: 'unconfigured' };
  }

  const bot = createTelegramBot(token.trim());
  try {
    const me = await bot.telegram.getMe();
    botUsernameCache = me.username;
    logger.info('bot', 'Telegram bot authenticated', { username: me.username, id: me.id });
  } catch (err) {
    logger.error('bot', 'Failed to call Telegram getMe()', { error: String(err) });
  }

  const base = (appUrl || process.env['APP_URL'] || '').replace(/\/$/, '');
  const secret = process.env['TELEGRAM_WEBHOOK_SECRET'] || undefined;
  if (base.startsWith('https://')) {
    const webhookUrl = `${base}/api/telegram/webhook`;
    try {
      await bot.telegram.setWebhook(webhookUrl, {
        secret_token: secret,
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
      logger.info('bot', 'Telegram webhook registered', { webhookUrl });
      return { initialized: true, username: botUsernameCache, webhookUrl, mode: 'webhook' };
    } catch (err) {
      logger.warn('bot', 'Failed to register Telegram webhook', { error: String(err) });
    }
  }

  return { initialized: true, username: botUsernameCache, webhookUrl: null, mode: 'webhook' };
}
