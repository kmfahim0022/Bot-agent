export type NavSection =
  | 'overview'
  | 'connect-bot'
  | 'groups'
  | 'channels'
  | 'moderation'
  | 'translation'
  | 'automation'
  | 'ai'
  | 'reactions'
  | 'analytics'
  | 'admins'
  | 'security'
  | 'logs'
  | 'backup'
  | 'integrations'
  | 'settings'
  | 'help';

export interface DbUser {
  id: number;
  uid: string;
  email: string;
  displayName: string;
  telegramUserId: string | null;
  telegramUsername: string | null;
  role: string;
  preferredLanguage: string;
}

export interface ConnectedBot {
  id: number;
  botId: string;
  botUsername: string;
  botName: string;
  webhookUrl: string | null;
  status: 'connected' | 'disconnected' | 'error' | string;
  lastVerifiedAt: string | null;
  lastUpdateAt: string | null;
  lastError: string | null;
  webhookDiagnostics: {
    url?: string | null;
    hasCustomCertificate?: boolean;
    pendingUpdateCount?: number;
    lastErrorDate?: string | null;
    lastErrorMessage?: string | null;
    maxConnections?: number;
    ipAddress?: string | null;
    error?: string;
  };
  chatCount?: number;
  pendingJobsCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface ModerationJobItem {
  id: number;
  botRecordId: number | null;
  jobType: string;
  telegramChatId: string | null;
  status: 'pending' | 'processing' | 'completed' | 'failed' | 'dead_letter' | string;
  retryCount: number;
  maxRetries: number;
  lastError: string | null;
  processingMs: number | null;
  createdAt: string;
  completedAt: string | null;
}

export interface QueueHealthData {
  databaseOk: boolean;
  dbLatencyMs: number;
  botsCount: number;
  queue: {
    counts: {
      pending: number;
      processing: number;
      completed: number;
      failed: number;
      dead_letter: number;
    };
    avgProcessingMs: number;
    oldestPendingDelaySec: number;
    recentJobs: ModerationJobItem[];
  };
}

export interface TelegramChat {
  id: number;
  botRecordId?: number | null;
  telegramChatId: string;
  title: string;
  username: string | null;
  chatType: 'group' | 'supergroup' | 'channel';
  status: string;
  botStatus: string;
  botPermissions: Record<string, boolean>;
  memberCount: number | null;
  lastSyncedAt: string;
  isOwner?: boolean;
}

export interface OverviewData {
  kpis: {
    activeGroups: number;
    activeChannels: number;
    protectedMembers: number;
    moderationEvents: number;
    translationRequests: number;
    activeAutomations: number;
    connectedBots?: number;
    pendingJobs?: number;
  };
  recentEvents: ModerationEventItem[];
  recentSecurity: SecurityEventItem[];
  botUsername: string | null;
  botActive: boolean;
}

export interface ModerationEventItem {
  id: number;
  chatId: number;
  telegramUserId: string;
  telegramUsername: string | null;
  action: string;
  reason: string;
  category: string;
  severity: string;
  confidence: number;
  reviewStatus: string;
  evidenceExcerpt: string | null;
  createdAt: string;
}

export interface SecurityEventItem {
  id: number;
  chatId: number | null;
  eventType: string;
  severity: string;
  actorTelegramId: string | null;
  description: string;
  resolved: boolean;
  createdAt: string;
}

export interface ChatSettingsItem {
  welcomeEnabled: boolean;
  welcomeMessage: string;
  welcomeButtons: Array<{ text: string; url: string }>;
  goodbyeEnabled: boolean;
  goodbyeMessage: string;
  captchaEnabled: boolean;
  captchaType: 'button' | 'math';
  joinRequestAutoApprove: boolean;
  newMemberRestrictMinutes: number;
  rulesText: string;
  emergencyLockdown: boolean;
  dataRetentionDays: number;
  aiEnabled: boolean;
  aiHumanApprovalRequired: boolean;
  pendingApprovals?: Array<{
    id: string;
    action: string;
    payload: Record<string, unknown>;
    requestedBy: string;
    createdAt: string;
  }>;
}

export interface ModerationRulesItem {
  antiSpamEnabled: boolean;
  repeatThreshold: number;
  duplicateWindowSec: number;
  floodMaxMessages: number;
  floodWindowSec: number;
  linkProtectionEnabled: boolean;
  allowAdminLinks: boolean;
  blockShorteners: boolean;
  blockForwardedLinks: boolean;
  blockedWords: string[];
  allowedWords: string[];
  violenceFilterEnabled: boolean;
  violenceSensitivity: 'low' | 'medium' | 'high';
  requireHumanReviewForViolence: boolean;
  warnThresholdForMute: number;
  muteDurationMinutes: number;
  warnThresholdForBan: number;
  banDurationMinutes: number;
  preserveEvidence: boolean;
}

export interface TranslationSettingsItem {
  enabled: boolean;
  provider: 'gemini';
  autoDetect: boolean;
  autoTranslateMessages: boolean;
  autoTranslateChannelPosts: boolean;
  sourceLanguage: string;
  targetLanguage: string;
  displayMode: 'bilingual' | 'translation_only';
  supportedLanguages: string[];
}

export interface TranslationUsageStats {
  totalRequests: number;
  liveApiCalls: number;
  cacheHits: number;
  failedCalls: number;
  totalCharacters: number;
  avgLatencyMs: number;
  lastUsedAt: string | null;
  lastError: string | null;
  model: string;
  endpoint: string;
}

export interface TranslationVerificationResult {
  ok: boolean;
  configured: boolean;
  keySource: 'TRANSLATION_PROVIDER_API_KEY' | 'GEMINI_API_KEY' | 'missing';
  endpoint: string;
  model: string;
  latencyMs: number;
  detectedLanguage?: string;
  sampleTranslatedText?: string;
  errorCode?: string;
  error?: string;
}

export interface ReactionSettingsItem {
  enabled: boolean;
  emojis: string[];
  selectionMode: 'random' | 'first' | 'rotate';
  lastReactionAt: string | null;
  totalReactionsSent: number;
  lastError: string | null;
}

export interface SupportedLanguage {
  code: string;
  name: string;
  nativeName: string;
}

export interface UserRestrictionItem {
  id: number;
  chatId: number;
  telegramUserId: string;
  telegramUsername: string | null;
  restrictionType: 'mute' | 'ban' | 'new_member_restrict' | string;
  reason: string;
  isPermanent: boolean;
  appealStatus: 'none' | 'pending' | 'approved' | 'rejected' | string;
  appealText: string | null;
  expiresAt: string | null;
  liftedAt: string | null;
  active: boolean;
  createdAt: string;
}
