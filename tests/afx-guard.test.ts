import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  clearModerationWindowCache,
  evaluateMessageModeration,
  extractUrlsAndDomains,
  type ModerationRuleConfig,
} from '../src/server/engines/moderationEngine.ts';
import {
  DEFAULT_GEMINI_TRANSLATION_ENDPOINT,
  formatTranslationDisplay,
  getGeminiTranslationConfig,
  getTranslationProvider,
  normalizeLanguageInput,
  SUPPORTED_LANGUAGES,
  TranslationError,
  validateGeminiEndpointUrl,
} from '../src/server/engines/translationEngine.ts';
import { pickReactionEmoji } from '../src/server/engines/reactionEngine.ts';
import { buildAnalyticsCsv } from '../src/server/engines/analyticsEngine.ts';
import { computeBackoffSeconds, extractUpdateMetadata } from '../src/server/engines/queueEngine.ts';
import { decryptText, encryptText, timingSafeEqualStr } from '../src/server/utils/crypto.ts';
import { createTelegramBot, markUpdateProcessed } from '../src/server/bot/telegramBot.ts';
import { apiRouter } from '../src/server/routes/api.ts';

const baseRules: ModerationRuleConfig = {
  antiSpamEnabled: true,
  repeatThreshold: 3,
  duplicateWindowSec: 60,
  floodMaxMessages: 4,
  floodWindowSec: 10,
  linkProtectionEnabled: true,
  allowAdminLinks: true,
  blockShorteners: true,
  blockForwardedLinks: true,
  blockedWords: ['free-nitro', 'scamcoin'],
  allowedWords: ['scamcoin-education'],
  violenceFilterEnabled: true,
  violenceSensitivity: 'medium',
  requireHumanReviewForViolence: true,
  warnThresholdForMute: 3,
  muteDurationMinutes: 60,
  warnThresholdForBan: 5,
  banDurationMinutes: 1440,
  preserveEvidence: true,
};

test('Bot initialization and duplicate update prevention', () => {
  const bot = createTelegramBot('123456:TEST_TOKEN_FOR_INIT_ONLY');
  assert.ok(bot);
  assert.equal(markUpdateProcessed(99001), true);
  assert.equal(markUpdateProcessed(99001), false);
});

test('Queue update metadata extraction and exponential backoff schedule', () => {
  const msgMeta = extractUpdateMetadata({
    update_id: 777123,
    message: { message_id: 42, chat: { id: -100999888 }, text: 'hello' },
  });
  assert.equal(msgMeta.updateId, '777123');
  assert.equal(msgMeta.updateType, 'message');
  assert.equal(msgMeta.telegramChatId, '-100999888');
  assert.equal(msgMeta.telegramMessageId, '42');

  const cbMeta = extractUpdateMetadata({
    update_id: 777124,
    callback_query: { id: 'q1', message: { chat: { id: -100555 } } },
  });
  assert.equal(cbMeta.updateType, 'callback_query');
  assert.equal(cbMeta.telegramChatId, '-100555');

  assert.equal(computeBackoffSeconds(1), 5);
  assert.equal(computeBackoffSeconds(2), 15);
  assert.equal(computeBackoffSeconds(3), 45);
  assert.equal(computeBackoffSeconds(4), 135);
  assert.equal(computeBackoffSeconds(8), 300);
});

test('AES-256-GCM encryption and timing-safe secret comparison', () => {
  const secret = 'sensitive-webhook-credential';
  const enc = encryptText(secret);
  assert.notEqual(enc, secret);
  assert.equal(decryptText(enc), secret);
  assert.equal(timingSafeEqualStr('abc123', 'abc123'), true);
  assert.equal(timingSafeEqualStr('abc123', 'abc124'), false);
});

test('Link filtering detects plain URLs, hidden text_link entities, shorteners, and respects admin & whitelist', () => {
  const extracted = extractUrlsAndDomains('Click here for docs', [
    { type: 'text_link', url: 'https://bit.ly/hidden-promo' },
  ]);
  assert.deepEqual(extracted.domains, ['bit.ly']);

  const shortenerVerdict = evaluateMessageModeration({
    chatKey: 'c1',
    userId: 'u1',
    text: 'Promo',
    entities: [{ type: 'text_link', url: 'https://bit.ly/abc' }],
    blockedDomains: [],
    allowedDomains: ['docs.afx.org'],
    rules: baseRules,
  });
  assert.equal(shortenerVerdict.flagged, true);
  assert.equal(shortenerVerdict.category, 'link');

  const allowedVerdict = evaluateMessageModeration({
    chatKey: 'c1',
    userId: 'u2',
    text: 'Read https://docs.afx.org/guide',
    blockedDomains: [],
    allowedDomains: ['docs.afx.org'],
    rules: baseRules,
  });
  assert.equal(allowedVerdict.flagged, false);

  const adminVerdict = evaluateMessageModeration({
    chatKey: 'c1',
    userId: 'admin1',
    text: 'Check https://partner.example.org',
    isAdmin: true,
    blockedDomains: [],
    allowedDomains: [],
    rules: baseRules,
  });
  assert.equal(adminVerdict.flagged, false);
});

test('Anti-spam detects repeated duplicate messages and flood bursts', () => {
  clearModerationWindowCache();
  const now = Date.now();
  const r1 = evaluateMessageModeration({
    chatKey: 'c2',
    userId: 'u10',
    text: 'Buy now!',
    blockedDomains: [],
    allowedDomains: [],
    rules: baseRules,
    nowMs: now,
  });
  const r2 = evaluateMessageModeration({
    chatKey: 'c2',
    userId: 'u10',
    text: 'Buy now!',
    blockedDomains: [],
    allowedDomains: [],
    rules: baseRules,
    nowMs: now + 1000,
  });
  const r3 = evaluateMessageModeration({
    chatKey: 'c2',
    userId: 'u10',
    text: 'Buy now!',
    blockedDomains: [],
    allowedDomains: [],
    rules: baseRules,
    nowMs: now + 2000,
  });
  assert.equal(r1.flagged, false);
  assert.equal(r2.flagged, false);
  assert.equal(r3.flagged, true);
  assert.equal(r3.category, 'spam');

  clearModerationWindowCache();
  for (let i = 0; i < 4; i++) {
    evaluateMessageModeration({
      chatKey: 'c2',
      userId: 'u11',
      text: `unique message ${i}`,
      blockedDomains: [],
      allowedDomains: [],
      rules: baseRules,
      nowMs: now + i * 100,
    });
  }
  const flood = evaluateMessageModeration({
    chatKey: 'c2',
    userId: 'u11',
    text: 'unique message 5',
    blockedDomains: [],
    allowedDomains: [],
    rules: baseRules,
    nowMs: now + 500,
  });
  assert.equal(flood.flagged, true);
  assert.equal(flood.action, 'mute');
  assert.equal(flood.category, 'flood');
});

test('Violence moderation distinguishes credible threats (queued for human review) from news context', () => {
  const threat = evaluateMessageModeration({
    chatKey: 'c3',
    userId: 'u20',
    text: 'I will kill you tomorrow',
    blockedDomains: [],
    allowedDomains: [],
    rules: baseRules,
  });
  assert.equal(threat.flagged, true);
  assert.equal(threat.action, 'review_queued');
  assert.equal(threat.needsHumanReview, true);

  const newsContext = evaluateMessageModeration({
    chatKey: 'c3',
    userId: 'u21',
    text: 'According to BBC news report, police investigated the incident.',
    blockedDomains: [],
    allowedDomains: [],
    rules: baseRules,
  });
  assert.equal(newsContext.flagged, false);
});

test('Google Gemini translation config covers named & custom languages, SSRF validation, and display modes', () => {
  assert.equal(SUPPORTED_LANGUAGES.length, 17);
  for (const code of ['bn', 'en', 'hi', 'ur', 'ar', 'zh', 'ja', 'ko', 'ru', 'fr', 'de', 'es']) {
    assert.ok(SUPPORTED_LANGUAGES.some((l) => l.code === code), `Missing required language ${code}`);
  }
  assert.equal(getTranslationProvider('gemini').name, 'gemini');
  assert.equal(getTranslationProvider().name, 'gemini');

  assert.deepEqual(normalizeLanguageInput('auto'), { code: 'auto', name: 'Auto-Detect' });
  assert.deepEqual(normalizeLanguageInput('bn'), { code: 'bn', name: 'Bengali' });
  assert.deepEqual(normalizeLanguageInput('it'), { code: 'it', name: 'it' });
  assert.deepEqual(normalizeLanguageInput('Swahili'), { code: 'swahili', name: 'Swahili' });
  assert.throws(() => normalizeLanguageInput('!!!invalid$$$'), TranslationError);

  assert.equal(validateGeminiEndpointUrl(''), DEFAULT_GEMINI_TRANSLATION_ENDPOINT);
  assert.equal(
    validateGeminiEndpointUrl('https://generativelanguage.googleapis.com/v1beta'),
    'https://generativelanguage.googleapis.com',
  );
  assert.throws(() => validateGeminiEndpointUrl('http://127.0.0.1:5000'), TranslationError);
  assert.throws(() => validateGeminiEndpointUrl('http://169.254.169.254/latest'), TranslationError);

  const cfg = getGeminiTranslationConfig({
    TRANSLATION_PROVIDER_API_KEY: 'test-key-123',
    TRANSLATION_PROVIDER_URL: 'https://generativelanguage.googleapis.com/',
  });
  assert.equal(cfg.configured, true);
  assert.equal(cfg.keySource, 'TRANSLATION_PROVIDER_API_KEY');
  assert.equal(cfg.endpoint, 'https://generativelanguage.googleapis.com');
  assert.equal(cfg.model, 'gemini-helium');

  const unconfigured = getGeminiTranslationConfig({
    TRANSLATION_PROVIDER_API_KEY: '',
    GEMINI_API_KEY: 'MY_GEMINI_API_KEY',
  });
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.keySource, 'missing');

  const bilingual = formatTranslationDisplay('Hola @user https://t.me/test 🔥', 'Hello @user https://t.me/test 🔥', 'es', 'en', 'bilingual');
  assert.ok(bilingual.includes('Hola') && bilingual.includes('Hello') && bilingual.includes('@user') && bilingual.includes('🔥'));

  const only = formatTranslationDisplay('Hola', 'Hello', 'es', 'en', 'translation_only');
  assert.equal(only, 'Hello');
});

test('Reaction picker supports first, rotate, and random modes', () => {
  assert.equal(pickReactionEmoji(['👍', '🔥'], 'first'), '👍');
  const r1 = pickReactionEmoji(['👍', '🔥'], 'rotate');
  const r2 = pickReactionEmoji(['👍', '🔥'], 'rotate');
  assert.notEqual(r1, r2);
});

test('Analytics CSV export neutralizes spreadsheet formula injection', () => {
  const csv = buildAnalyticsCsv({
    timeframe: 'weekly',
    telegramReported: { totalMembersObserved: 100, chatsWithMemberData: 1, note: 'real' },
    localComputed: {
      totalModerationActions: 5,
      warnings: 3,
      mutes: 1,
      bans: 1,
      spamDetections: 2,
      translationsCount: 10,
      reactionsSent: 4,
    },
    dailySeries: [{ date: '=CMD()', moderation: 1, spam: 0, translations: 2 }],
  });
  assert.ok(csv.includes("'=CMD()"));
});

test('API security rejects invalid cron secrets, invalid webhook secrets, and malformed webhook payloads', async () => {
  process.env['TELEGRAM_WEBHOOK_SECRET'] = 'super-secret-token';
  process.env['CRON_SECRET'] = 'cron-secret-value';
  const app = express();
  app.use(express.json());
  app.use('/api', apiRouter);

  const server = app.listen(0);
  const addr = server.address();
  const port = typeof addr === 'object' && addr ? addr.port : 0;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const queueCronWrongSecret = await fetch(`${baseUrl}/api/queue/process`, {
      headers: { Authorization: 'Bearer wrong-cron-secret' },
    });
    assert.equal(queueCronWrongSecret.status, 401);

    const webhookRes = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': 'wrong-secret',
      },
      body: JSON.stringify({ update_id: 1 }),
    });
    assert.equal(webhookRes.status, 401);

    const badBroadcastRes = await fetch(`${baseUrl}/api/broadcast/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: '   ' }),
    });
    assert.equal(badBroadcastRes.status, 400);

    const badBroadcastBtnRes = await fetch(`${baseUrl}/api/broadcast/groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: 'Check announcement',
        targetTypes: ['channel'],
        buttons: [{ text: 'Open', url: 'javascript:alert(1)' }],
      }),
    });
    assert.equal(badBroadcastBtnRes.status, 400);

    const badBulkReviewRes = await fetch(`${baseUrl}/api/chats/1/moderation/events/bulk-review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ eventIds: [], decision: 'approved' }),
    });
    assert.ok([400, 403].includes(badBulkReviewRes.status));

    const badResolveRestrictionRes = await fetch(`${baseUrl}/api/chats/1/moderation/restrictions/1/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision: 'invalid_action' }),
    });
    assert.ok([400, 403].includes(badResolveRestrictionRes.status));

    const webhookMissingUpdateId = await fetch(`${baseUrl}/api/telegram/webhook`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Telegram-Bot-Api-Secret-Token': 'super-secret-token',
      },
      body: JSON.stringify({ invalid: true }),
    });
    assert.equal(webhookMissingUpdateId.status, 400);
  } finally {
    server.close();
  }
});
