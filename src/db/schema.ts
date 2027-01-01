import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name').default('').notNull(),
  telegramUserId: text('telegram_user_id'),
  telegramUsername: text('telegram_username'),
  role: text('role').default('user').notNull(),
  preferredLanguage: text('preferred_language').default('en').notNull(),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const userSessions = pgTable(
  'user_sessions',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    sessionTokenHash: text('session_token_hash').notNull().unique(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_user_sessions_user_id').on(t.userId), index('idx_user_sessions_expires').on(t.expiresAt)],
);

export const telegramBots = pgTable(
  'telegram_bots',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    botId: text('bot_id').notNull().unique(),
    botUsername: text('bot_username').notNull(),
    botName: text('bot_name').default('').notNull(),
    encryptedToken: text('encrypted_token').notNull(),
    encryptedWebhookSecret: text('encrypted_webhook_secret').notNull(),
    webhookSecretHash: text('webhook_secret_hash').notNull(),
    webhookUrl: text('webhook_url'),
    status: text('status').default('connected').notNull(), // 'connected' | 'disconnected' | 'error'
    lastVerifiedAt: timestamp('last_verified_at'),
    lastUpdateAt: timestamp('last_update_at'),
    lastError: text('last_error'),
    webhookDiagnostics: jsonb('webhook_diagnostics').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [index('idx_telegram_bots_user').on(t.userId), index('idx_telegram_bots_secret_hash').on(t.webhookSecretHash)],
);

export const telegramChats = pgTable(
  'telegram_chats',
  {
    id: serial('id').primaryKey(),
    botRecordId: integer('bot_record_id').references(() => telegramBots.id, { onDelete: 'set null' }),
    telegramChatId: text('telegram_chat_id').notNull().unique(),
    title: text('title').notNull(),
    username: text('username'),
    chatType: text('chat_type').notNull(), // 'group' | 'supergroup' | 'channel'
    status: text('status').default('active').notNull(), // 'active' | 'disconnected' | 'lockdown'
    botStatus: text('bot_status').default('member').notNull(), // 'administrator' | 'member' | 'left' | 'kicked'
    botPermissions: jsonb('bot_permissions').$type<Record<string, boolean>>().default({}).notNull(),
    memberCount: integer('member_count'),
    inviteLink: text('invite_link'),
    description: text('description'),
    lastSyncedAt: timestamp('last_synced_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_telegram_chats_type_status').on(t.chatType, t.status),
    index('idx_telegram_chats_bot').on(t.botRecordId),
  ],
);

export const chatOwners = pgTable(
  'chat_owners',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    telegramUserId: text('telegram_user_id'),
    telegramUsername: text('telegram_username'),
    isPrimary: boolean('is_primary').default(true).notNull(),
    verifiedAt: timestamp('verified_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_chat_owners_chat_user').on(t.chatId, t.userId),
    index('idx_chat_owners_user').on(t.userId),
  ],
);

export const chatAdministrators = pgTable(
  'chat_administrators',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    telegramUserId: text('telegram_user_id').notNull(),
    telegramUsername: text('telegram_username'),
    roleName: text('role_name').default('moderator').notNull(),
    canManageModeration: boolean('can_manage_moderation').default(true).notNull(),
    canManageTranslation: boolean('can_manage_translation').default(true).notNull(),
    canManageAutomation: boolean('can_manage_automation').default(false).notNull(),
    canManageReactions: boolean('can_manage_reactions').default(true).notNull(),
    canPublish: boolean('can_publish').default(false).notNull(),
    canViewLogs: boolean('can_view_logs').default(true).notNull(),
    isTelegramAdmin: boolean('is_telegram_admin').default(false).notNull(),
    addedByUserId: integer('added_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('uq_chat_admins_chat_tg').on(t.chatId, t.telegramUserId),
    index('idx_chat_admins_user').on(t.userId),
  ],
);

export const chatSettings = pgTable('chat_settings', {
  id: serial('id').primaryKey(),
  chatId: integer('chat_id')
    .references(() => telegramChats.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  welcomeEnabled: boolean('welcome_enabled').default(true).notNull(),
  welcomeMessage: text('welcome_message')
    .default('Welcome to {chat}, {user}! Please review the community rules.')
    .notNull(),
  welcomeButtons: jsonb('welcome_buttons')
    .$type<Array<{ text: string; url: string }>>()
    .default([])
    .notNull(),
  goodbyeEnabled: boolean('goodbye_enabled').default(false).notNull(),
  goodbyeMessage: text('goodbye_message').default('{user} has left {chat}.').notNull(),
  captchaEnabled: boolean('captcha_enabled').default(false).notNull(),
  captchaType: text('captcha_type').default('button').notNull(),
  joinRequestAutoApprove: boolean('join_request_auto_approve').default(false).notNull(),
  newMemberRestrictMinutes: integer('new_member_restrict_minutes').default(0).notNull(),
  rulesText: text('rules_text')
    .default('1. Be respectful.\n2. No spam or unauthorized links.\n3. Follow Telegram Terms of Service.')
    .notNull(),
  emergencyLockdown: boolean('emergency_lockdown').default(false).notNull(),
  dataRetentionDays: integer('data_retention_days').default(30).notNull(),
  aiEnabled: boolean('ai_enabled').default(false).notNull(),
  aiHumanApprovalRequired: boolean('ai_human_approval_required').default(true).notNull(),
  encryptedSecrets: text('encrypted_secrets'),
  pendingApprovals: jsonb('pending_approvals')
    .$type<Array<{ id: string; action: string; payload: Record<string, unknown>; requestedBy: string; createdAt: string }>>()
    .default([])
    .notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const moderationRules = pgTable('moderation_rules', {
  id: serial('id').primaryKey(),
  chatId: integer('chat_id')
    .references(() => telegramChats.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  antiSpamEnabled: boolean('anti_spam_enabled').default(true).notNull(),
  repeatThreshold: integer('repeat_threshold').default(3).notNull(),
  duplicateWindowSec: integer('duplicate_window_sec').default(60).notNull(),
  floodMaxMessages: integer('flood_max_messages').default(6).notNull(),
  floodWindowSec: integer('flood_window_sec').default(10).notNull(),
  linkProtectionEnabled: boolean('link_protection_enabled').default(true).notNull(),
  allowAdminLinks: boolean('allow_admin_links').default(true).notNull(),
  blockShorteners: boolean('block_shorteners').default(true).notNull(),
  blockForwardedLinks: boolean('block_forwarded_links').default(true).notNull(),
  blockedWords: jsonb('blocked_words').$type<string[]>().default([]).notNull(),
  allowedWords: jsonb('allowed_words').$type<string[]>().default([]).notNull(),
  violenceFilterEnabled: boolean('violence_filter_enabled').default(true).notNull(),
  violenceSensitivity: text('violence_sensitivity').default('medium').notNull(),
  requireHumanReviewForViolence: boolean('require_human_review_for_violence').default(true).notNull(),
  warnThresholdForMute: integer('warn_threshold_for_mute').default(3).notNull(),
  muteDurationMinutes: integer('mute_duration_minutes').default(60).notNull(),
  warnThresholdForBan: integer('warn_threshold_for_ban').default(5).notNull(),
  banDurationMinutes: integer('ban_duration_minutes').default(1440).notNull(),
  preserveEvidence: boolean('preserve_evidence').default(true).notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const moderationEvents = pgTable(
  'moderation_events',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    telegramUsername: text('telegram_username'),
    messageId: text('message_id'),
    action: text('action').notNull(),
    reason: text('reason').notNull(),
    category: text('category').notNull(),
    severity: text('severity').default('medium').notNull(),
    confidence: integer('confidence').default(100).notNull(),
    reviewStatus: text('review_status').default('auto_applied').notNull(),
    evidenceExcerpt: text('evidence_excerpt'),
    moderatorUserId: integer('moderator_user_id').references(() => users.id, { onDelete: 'set null' }),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_mod_events_chat_created').on(t.chatId, t.createdAt),
    index('idx_mod_events_review').on(t.chatId, t.reviewStatus),
    index('idx_mod_events_expires').on(t.expiresAt),
  ],
);

export const userWarnings = pgTable(
  'user_warnings',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    telegramUsername: text('telegram_username'),
    reason: text('reason').notNull(),
    issuedBy: text('issued_by').default('system').notNull(),
    active: boolean('active').default(true).notNull(),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_user_warnings_chat_user').on(t.chatId, t.telegramUserId, t.active)],
);

export const userRestrictions = pgTable(
  'user_restrictions',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    telegramUsername: text('telegram_username'),
    restrictionType: text('restriction_type').notNull(), // 'mute' | 'ban' | 'new_member_restrict'
    reason: text('reason').notNull(),
    isPermanent: boolean('is_permanent').default(false).notNull(),
    appealStatus: text('appeal_status').default('none').notNull(),
    appealText: text('appeal_text'),
    expiresAt: timestamp('expires_at'),
    liftedAt: timestamp('lifted_at'),
    active: boolean('active').default(true).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_user_restrictions_active_exp').on(t.active, t.expiresAt),
    index('idx_user_restrictions_chat_user').on(t.chatId, t.telegramUserId),
  ],
);

export const blockedDomains = pgTable(
  'blocked_domains',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    domain: text('domain').notNull(),
    reason: text('reason').default('Policy restriction').notNull(),
    addedByUserId: integer('added_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_blocked_domains_chat_domain').on(t.chatId, t.domain)],
);

export const allowedDomains = pgTable(
  'allowed_domains',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    domain: text('domain').notNull(),
    note: text('note').default('Approved domain').notNull(),
    addedByUserId: integer('added_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_allowed_domains_chat_domain').on(t.chatId, t.domain)],
);

export const translationSettings = pgTable('translation_settings', {
  id: serial('id').primaryKey(),
  chatId: integer('chat_id')
    .references(() => telegramChats.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  enabled: boolean('enabled').default(false).notNull(),
  provider: text('provider').default('gemini').notNull(),
  autoDetect: boolean('auto_detect').default(true).notNull(),
  autoTranslateMessages: boolean('auto_translate_messages').default(false).notNull(),
  autoTranslateChannelPosts: boolean('auto_translate_channel_posts').default(false).notNull(),
  sourceLanguage: text('source_language').default('auto').notNull(),
  targetLanguage: text('target_language').default('en').notNull(),
  displayMode: text('display_mode').default('bilingual').notNull(), // 'bilingual' | 'translation_only'
  supportedLanguages: jsonb('supported_languages')
    .$type<string[]>()
    .default(['bn', 'en', 'hi', 'ur', 'ar', 'zh', 'ja', 'ko', 'ru', 'fr', 'de', 'es', 'pt', 'tr', 'id', 'th', 'vi'])
    .notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const translationHistory = pgTable(
  'translation_history',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    sourceHash: text('source_hash').notNull(),
    sourceLanguage: text('source_language').notNull(),
    targetLanguage: text('target_language').notNull(),
    sourceText: text('source_text').notNull(),
    translatedText: text('translated_text').notNull(),
    provider: text('provider').notNull(),
    cachedHit: boolean('cached_hit').default(false).notNull(),
    characterCount: integer('character_count').default(0).notNull(),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_translation_cache_lookup').on(t.chatId, t.sourceHash, t.targetLanguage),
    index('idx_translation_history_expires').on(t.expiresAt),
  ],
);

export const automationJobs = pgTable(
  'automation_jobs',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    name: text('name').notNull(),
    jobType: text('job_type').notNull(),
    enabled: boolean('enabled').default(true).notNull(),
    intervalMinutes: integer('interval_minutes').default(60).notNull(),
    config: jsonb('config').$type<Record<string, unknown>>().default({}).notNull(),
    retryCount: integer('retry_count').default(0).notNull(),
    maxRetries: integer('max_retries').default(3).notNull(),
    lastStatus: text('last_status').default('idle').notNull(),
    lastError: text('last_error'),
    lastRunAt: timestamp('last_run_at'),
    nextRunAt: timestamp('next_run_at').defaultNow().notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_automation_jobs_due').on(t.enabled, t.nextRunAt)],
);

export const automationLogs = pgTable(
  'automation_logs',
  {
    id: serial('id').primaryKey(),
    jobId: integer('job_id')
      .references(() => automationJobs.id, { onDelete: 'cascade' })
      .notNull(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    status: text('status').notNull(),
    message: text('message').notNull(),
    durationMs: integer('duration_ms').default(0).notNull(),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_automation_logs_chat').on(t.chatId, t.createdAt)],
);

export const scheduledMessages = pgTable(
  'scheduled_messages',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    authorUserId: integer('author_user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    content: text('content').notNull(),
    parseMode: text('parse_mode').default('HTML').notNull(),
    buttons: jsonb('buttons').$type<Array<{ text: string; url: string }>>().default([]).notNull(),
    status: text('status').default('draft').notNull(),
    crossPublishChatIds: jsonb('cross_publish_chat_ids').$type<number[]>().default([]).notNull(),
    pinAfterPublish: boolean('pin_after_publish').default(false).notNull(),
    telegramMessageId: text('telegram_message_id'),
    scheduledFor: timestamp('scheduled_for'),
    publishedAt: timestamp('published_at'),
    errorMessage: text('error_message'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_scheduled_messages_status_for').on(t.status, t.scheduledFor)],
);

export const reactionSettings = pgTable('reaction_settings', {
  id: serial('id').primaryKey(),
  chatId: integer('chat_id')
    .references(() => telegramChats.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  enabled: boolean('enabled').default(false).notNull(),
  emojis: jsonb('emojis').$type<string[]>().default(['👍', '🔥', '❤️']).notNull(),
  selectionMode: text('selection_mode').default('random').notNull(),
  lastReactionAt: timestamp('last_reaction_at'),
  totalReactionsSent: integer('total_reactions_sent').default(0).notNull(),
  lastError: text('last_error'),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

export const analyticsEvents = pgTable(
  'analytics_events',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    eventType: text('event_type').notNull(),
    dataSource: text('data_source').default('local_computed').notNull(), // 'telegram_api' | 'local_computed'
    metricValue: integer('metric_value').default(1).notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_analytics_chat_type_date').on(t.chatId, t.eventType, t.createdAt),
    index('idx_analytics_expires').on(t.expiresAt),
  ],
);

export const securityEvents = pgTable(
  'security_events',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id').references(() => telegramChats.id, { onDelete: 'cascade' }),
    eventType: text('event_type').notNull(),
    severity: text('severity').default('warning').notNull(),
    actorTelegramId: text('actor_telegram_id'),
    description: text('description').notNull(),
    resolved: boolean('resolved').default(false).notNull(),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_security_events_chat_created').on(t.chatId, t.createdAt)],
);

export const auditLogs = pgTable(
  'audit_logs',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id').references(() => telegramChats.id, { onDelete: 'cascade' }),
    userId: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
    actorEmail: text('actor_email'),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    details: jsonb('details').$type<Record<string, unknown>>().default({}).notNull(),
    ipAddress: text('ip_address'),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_audit_logs_chat_created').on(t.chatId, t.createdAt),
    index('idx_audit_logs_expires').on(t.expiresAt),
  ],
);

export const integrations = pgTable(
  'integrations',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    provider: text('provider').notNull(),
    displayName: text('display_name').notNull(),
    status: text('status').default('configured').notNull(),
    configSummary: jsonb('config_summary').$type<Record<string, unknown>>().default({}).notNull(),
    encryptedCredentials: text('encrypted_credentials'),
    lastCheckedAt: timestamp('last_checked_at'),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (t) => [uniqueIndex('uq_integrations_user_provider').on(t.userId, t.provider)],
);

export const backupRecords = pgTable(
  'backup_records',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id').references(() => telegramChats.id, { onDelete: 'cascade' }),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    backupType: text('backup_type').notNull(),
    format: text('format').default('json').notNull(),
    sizeBytes: integer('size_bytes').default(0).notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().default({}).notNull(),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_backups_user_chat').on(t.userId, t.chatId)],
);

export const memberNotes = pgTable(
  'member_notes',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    telegramUserId: text('telegram_user_id').notNull(),
    telegramUsername: text('telegram_username'),
    note: text('note').notNull(),
    authorUserId: integer('author_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_member_notes_chat_user').on(t.chatId, t.telegramUserId)],
);

export const chatPolls = pgTable(
  'chat_polls',
  {
    id: serial('id').primaryKey(),
    chatId: integer('chat_id')
      .references(() => telegramChats.id, { onDelete: 'cascade' })
      .notNull(),
    question: text('question').notNull(),
    options: jsonb('options').$type<string[]>().notNull(),
    pollType: text('poll_type').default('regular').notNull(), // 'regular' | 'quiz'
    correctOptionId: integer('correct_option_id'),
    isAnonymous: boolean('is_anonymous').default(true).notNull(),
    telegramMessageId: text('telegram_message_id'),
    telegramPollId: text('telegram_poll_id'),
    createdByUserId: integer('created_by_user_id').references(() => users.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [index('idx_chat_polls_chat').on(t.chatId)],
);

export const webhookUpdates = pgTable(
  'webhook_updates',
  {
    id: serial('id').primaryKey(),
    botRecordId: integer('bot_record_id').references(() => telegramBots.id, { onDelete: 'cascade' }),
    updateId: text('update_id').notNull(),
    updateType: text('update_type').default('unknown').notNull(),
    telegramChatId: text('telegram_chat_id'),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').default('pending').notNull(), // 'pending' | 'processing' | 'completed' | 'failed' | 'dead_letter'
    receivedAt: timestamp('received_at').defaultNow().notNull(),
    processedAt: timestamp('processed_at'),
  },
  (t) => [
    uniqueIndex('uq_webhook_updates_bot_update').on(t.botRecordId, t.updateId),
    index('idx_webhook_updates_status').on(t.status, t.receivedAt),
  ],
);

export const moderationJobs = pgTable(
  'moderation_jobs',
  {
    id: serial('id').primaryKey(),
    botRecordId: integer('bot_record_id').references(() => telegramBots.id, { onDelete: 'cascade' }),
    webhookUpdateId: integer('webhook_update_id')
      .references(() => webhookUpdates.id, { onDelete: 'cascade' })
      .notNull(),
    telegramChatId: text('telegram_chat_id'),
    telegramMessageId: text('telegram_message_id'),
    idempotencyKey: text('idempotency_key').notNull().unique(),
    jobType: text('job_type').default('telegram_update').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    status: text('status').default('pending').notNull(), // 'pending' | 'processing' | 'completed' | 'failed' | 'dead_letter'
    retryCount: integer('retry_count').default(0).notNull(),
    maxRetries: integer('max_retries').default(4).notNull(),
    lockedAt: timestamp('locked_at'),
    nextRetryAt: timestamp('next_retry_at').defaultNow().notNull(),
    lastError: text('last_error'),
    processingMs: integer('processing_ms'),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    index('idx_mod_jobs_status_retry').on(t.status, t.nextRetryAt),
    index('idx_mod_jobs_locked').on(t.status, t.lockedAt),
    index('idx_mod_jobs_bot').on(t.botRecordId, t.createdAt),
  ],
);

