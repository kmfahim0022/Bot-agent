import { GoogleGenAI } from '@google/genai';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { analyticsEvents, chatSettings, translationHistory, translationSettings } from '../../db/schema.ts';
import { sha256Hex } from '../utils/crypto.ts';
import { logger } from '../utils/logger.ts';

export const DEFAULT_GEMINI_TRANSLATION_ENDPOINT = 'https://generativelanguage.googleapis.com';
export const GEMINI_TRANSLATION_MODEL = 'gemini-helium';
export const DEFAULT_TRANSLATION_TIMEOUT_MS = 15000;

export const SUPPORTED_LANGUAGES = [
  { code: 'bn', name: 'Bengali', nativeName: 'বাংলা' },
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'hi', name: 'Hindi', nativeName: 'हिन्दी' },
  { code: 'ur', name: 'Urdu', nativeName: 'اردو' },
  { code: 'ar', name: 'Arabic', nativeName: 'العربية' },
  { code: 'zh', name: 'Chinese', nativeName: '中文' },
  { code: 'ja', name: 'Japanese', nativeName: '日本語' },
  { code: 'ko', name: 'Korean', nativeName: '한국어' },
  { code: 'ru', name: 'Russian', nativeName: 'Русский' },
  { code: 'fr', name: 'French', nativeName: 'Français' },
  { code: 'de', name: 'German', nativeName: 'Deutsch' },
  { code: 'es', name: 'Spanish', nativeName: 'Español' },
  { code: 'pt', name: 'Portuguese', nativeName: 'Português' },
  { code: 'tr', name: 'Turkish', nativeName: 'Türkçe' },
  { code: 'id', name: 'Indonesian', nativeName: 'Bahasa Indonesia' },
  { code: 'th', name: 'Thai', nativeName: 'ไทย' },
  { code: 'vi', name: 'Vietnamese', nativeName: 'Tiếng Việt' },
] as const;

export type TranslationErrorCode =
  | 'CONFIG_ERROR'
  | 'INVALID_ENDPOINT'
  | 'INVALID_LANGUAGE'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'PERMISSION_DENIED'
  | 'AUTH_OR_REQUEST_ERROR'
  | 'MALFORMED_RESPONSE'
  | 'PROVIDER_ERROR';

export class TranslationError extends Error {
  readonly code: TranslationErrorCode;
  readonly statusCode: number;
  readonly retryable: boolean;

  constructor(
    message: string,
    code: TranslationErrorCode = 'PROVIDER_ERROR',
    statusCode = 502,
    retryable = false,
  ) {
    super(message);
    this.name = 'TranslationError';
    this.code = code;
    this.statusCode = statusCode;
    this.retryable = retryable;
  }
}

export interface GeminiTranslationConfig {
  configured: boolean;
  apiKey: string | null;
  keySource: 'TRANSLATION_PROVIDER_API_KEY' | 'GEMINI_API_KEY' | 'missing';
  endpoint: string;
  endpointHost: string;
  model: string;
  timeoutMs: number;
}

export interface TranslationResult {
  sourceLanguage: string;
  targetLanguage: string;
  translatedText: string;
  formattedOutput: string;
  provider: 'gemini';
  model: string;
  latencyMs: number;
  cachedHit: boolean;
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
  keySource: GeminiTranslationConfig['keySource'];
  endpoint: string;
  model: string;
  latencyMs: number;
  detectedLanguage?: string;
  sampleTranslatedText?: string;
  errorCode?: TranslationErrorCode;
  error?: string;
}

export interface TranslationProvider {
  name: string;
  isConfigured(): boolean;
  translate(
    text: string,
    sourceLanguage: string,
    targetLanguage: string,
    options?: { timeoutMs?: number },
  ): Promise<{ detectedLanguage: string; translatedText: string; latencyMs: number }>;
}

const BLOCKED_HOSTS = new Set(['localhost', '127.0.0.1', '0.0.0.0', '::1', '169.254.169.254']);

export function validateGeminiEndpointUrl(rawUrl?: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) {
    return DEFAULT_GEMINI_TRANSLATION_ENDPOINT;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new TranslationError(
      'TRANSLATION_PROVIDER_URL must be a valid URL.',
      'INVALID_ENDPOINT',
      500,
    );
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new TranslationError(
      'TRANSLATION_PROVIDER_URL must use http or https protocol.',
      'INVALID_ENDPOINT',
      500,
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (
    BLOCKED_HOSTS.has(host) ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.startsWith('10.') ||
    host.startsWith('192.168.') ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    host.startsWith('169.254.')
  ) {
    throw new TranslationError(
      'Private, loopback, or metadata endpoints are blocked for TRANSLATION_PROVIDER_URL.',
      'INVALID_ENDPOINT',
      500,
    );
  }

  // Return origin (plus non-version path prefix if using a custom proxy gateway, stripping trailing slash)
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (!cleanPath || cleanPath === '/' || cleanPath.startsWith('/v1')) {
    return parsed.origin;
  }
  return `${parsed.origin}${cleanPath}`;
}

export function getGeminiTranslationConfig(
  env: Record<string, string | undefined> = process.env,
): GeminiTranslationConfig {
  const primaryKey = env['TRANSLATION_PROVIDER_API_KEY']?.trim() || '';
  const fallbackKey = env['GEMINI_API_KEY']?.trim() || '';

  const isValidKey = (k: string): boolean =>
    Boolean(k) &&
    k !== 'MY_GEMINI_API_KEY' &&
    k !== 'YOUR_TRANSLATION_PROVIDER_API_KEY' &&
    k !== 'REPLACE_ME';

  let apiKey: string | null = null;
  let keySource: GeminiTranslationConfig['keySource'] = 'missing';
  if (isValidKey(primaryKey)) {
    apiKey = primaryKey;
    keySource = 'TRANSLATION_PROVIDER_API_KEY';
  } else if (isValidKey(fallbackKey)) {
    apiKey = fallbackKey;
    keySource = 'GEMINI_API_KEY';
  }

  const endpoint = validateGeminiEndpointUrl(env['TRANSLATION_PROVIDER_URL']);
  const endpointHost = new URL(endpoint).host;

  const rawTimeout = Number(env['TRANSLATION_TIMEOUT_MS']);
  const timeoutMs =
    Number.isFinite(rawTimeout) && rawTimeout >= 2000 && rawTimeout <= 60000
      ? Math.round(rawTimeout)
      : DEFAULT_TRANSLATION_TIMEOUT_MS;

  return {
    configured: Boolean(apiKey),
    apiKey,
    keySource,
    endpoint,
    endpointHost,
    model: GEMINI_TRANSLATION_MODEL,
    timeoutMs,
  };
}

export function normalizeLanguageInput(raw: string): { code: string; name: string } {
  const cleaned = raw.trim();
  if (!cleaned || cleaned.length > 32 || !/^[a-zA-Z][a-zA-Z0-9\s_-]*$/.test(cleaned)) {
    throw new TranslationError(
      'Specify a valid ISO language code or language name (e.g. bn, en, hi, ur, ar, zh, ja, ko, ru, fr, de, es, it).',
      'INVALID_LANGUAGE',
      400,
    );
  }
  const lower = cleaned.toLowerCase();
  if (lower === 'auto') {
    return { code: 'auto', name: 'Auto-Detect' };
  }
  const match = SUPPORTED_LANGUAGES.find(
    (l) => l.code === lower || l.name.toLowerCase() === lower || l.nativeName.toLowerCase() === lower,
  );
  if (match) {
    return { code: match.code, name: match.name };
  }
  return { code: lower, name: cleaned };
}

function mapGeminiSdkError(err: unknown, timeoutMs: number): TranslationError {
  if (err instanceof TranslationError) {
    return err;
  }

  const message = err instanceof Error ? err.message : String(err);
  const lower = message.toLowerCase();
  const statusProp =
    typeof err === 'object' && err !== null && 'status' in err
      ? Number((err as { status?: unknown }).status)
      : NaN;

  if (
    (err instanceof Error && err.name === 'AbortError') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('aborted') ||
    statusProp === 408 ||
    statusProp === 504
  ) {
    return new TranslationError(
      `Google Gemini translation request timed out after ${timeoutMs}ms.`,
      'TIMEOUT',
      504,
      false,
    );
  }

  if (statusProp === 429 || lower.includes('429') || lower.includes('resource_exhausted') || lower.includes('quota')) {
    return new TranslationError(
      'Google Gemini API rate limit or quota exceeded. Please retry shortly.',
      'RATE_LIMITED',
      429,
      true,
    );
  }

  if (
    statusProp === 401 ||
    statusProp === 403 ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized') ||
    lower.includes('forbidden')
  ) {
    return new TranslationError(
      'Google Gemini API authentication failed or lacks permission. Verify TRANSLATION_PROVIDER_API_KEY.',
      'PERMISSION_DENIED',
      403,
      false,
    );
  }

  if (
    statusProp === 400 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid argument')
  ) {
    return new TranslationError(
      'Google Gemini rejected the translation request or API key. Check TRANSLATION_PROVIDER_API_KEY.',
      'AUTH_OR_REQUEST_ERROR',
      400,
      false,
    );
  }

  if (statusProp >= 500 || lower.includes('fetch failed') || lower.includes('econnreset') || lower.includes('enotfound')) {
    return new TranslationError(
      'Temporary network or upstream error contacting Google Gemini API.',
      'PROVIDER_ERROR',
      502,
      true,
    );
  }

  return new TranslationError(
    `Google Gemini translation failed: ${message.slice(0, 200)}`,
    'PROVIDER_ERROR',
    502,
    false,
  );
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new TranslationError(
              `Google Gemini translation request timed out after ${timeoutMs}ms.`,
              'TIMEOUT',
              504,
              false,
            ),
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export class GeminiTranslationProvider implements TranslationProvider {
  readonly name = 'gemini' as const;

  isConfigured(): boolean {
    try {
      return getGeminiTranslationConfig().configured;
    } catch {
      return false;
    }
  }

  async translate(
    text: string,
    sourceLanguage: string,
    targetLanguage: string,
    options?: { timeoutMs?: number },
  ): Promise<{ detectedLanguage: string; translatedText: string; latencyMs: number }> {
    const config = getGeminiTranslationConfig();
    if (!config.configured || !config.apiKey) {
      throw new TranslationError(
        'Translation API key is missing. Configure TRANSLATION_PROVIDER_API_KEY on the server.',
        'CONFIG_ERROR',
        503,
        false,
      );
    }

    const effectiveTimeoutMs = options?.timeoutMs ?? config.timeoutMs;
    const normalizedTarget = normalizeLanguageInput(targetLanguage);
    const normalizedSource =
      !sourceLanguage || sourceLanguage.trim().toLowerCase() === 'auto'
        ? { code: 'auto', name: 'Auto-Detect' }
        : normalizeLanguageInput(sourceLanguage);

    const sourceDirective =
      normalizedSource.code === 'auto'
        ? 'Automatically detect the exact source language of the input text.'
        : `The source language is ${normalizedSource.name} (${normalizedSource.code}).`;

    const ai = new GoogleGenAI({
      apiKey: config.apiKey,
      httpOptions: {
        baseUrl: config.endpoint,
        timeout: effectiveTimeoutMs,
        headers: { 'User-Agent': 'aistudio-build' },
      },
    });

    const systemInstruction = [
      `You are an accurate multilingual translator for Telegram groups and channels.`,
      sourceDirective,
      `Translate the text naturally and accurately into ${normalizedTarget.name} (${normalizedTarget.code}).`,
      `Strict preservation requirements:`,
      `1. Preserve every emoji exactly as it appears.`,
      `2. Preserve every Telegram @username and #hashtag verbatim.`,
      `3. Preserve every URL (http://, https://, t.me/, domain links) verbatim without translating or altering it.`,
      `4. Preserve all Telegram formatting tags and syntax (<b>, </b>, <i>, </i>, <u>, </u>, <s>, </s>, <code>, </code>, <pre>, </pre>, <a href="...">, </a>, <tg-spoiler>, Markdown *bold*, _italic_, \`code\`, [label](url)) verbatim, translating only the human text inside or around them.`,
      `5. Preserve line breaks and paragraph spacing.`,
      `6. Return ONLY JSON matching the schema with no commentary.`,
    ].join('\n');

    const startedAt = Date.now();
    const maxAttempts = 2;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const interaction = await runWithTimeout(
          ai.interactions.create({
            model: config.model,
            system_instruction: systemInstruction,
            input: text.slice(0, 4000),
            store: false,
            response_format: {
              type: 'text',
              mime_type: 'application/json',
              schema: {
                type: 'object',
                properties: {
                  detectedLanguage: {
                    type: 'string',
                    description: 'Detected source language ISO 639-1 code (for example en, bn, hi, ur, ar, zh, ja, ko, ru, fr, de, es)',
                  },
                  translatedText: {
                    type: 'string',
                    description: 'Translated text with all emojis, @usernames, URLs, and Telegram formatting preserved',
                  },
                },
                required: ['detectedLanguage', 'translatedText'],
              },
            },
          }),
          effectiveTimeoutMs,
        );

        const rawOutput = interaction.output_text?.trim() || '';
        if (!rawOutput) {
          throw new TranslationError(
            'Google Gemini returned an empty translation response.',
            'MALFORMED_RESPONSE',
            502,
            true,
          );
        }

        let parsed: { detectedLanguage?: unknown; translatedText?: unknown };
        try {
          parsed = JSON.parse(rawOutput) as { detectedLanguage?: unknown; translatedText?: unknown };
        } catch {
          throw new TranslationError(
            'Google Gemini returned non-JSON translation output.',
            'MALFORMED_RESPONSE',
            502,
            true,
          );
        }

        const translatedText = typeof parsed.translatedText === 'string' ? parsed.translatedText : '';
        if (!translatedText.trim()) {
          throw new TranslationError(
            'Google Gemini returned an empty translatedText field.',
            'MALFORMED_RESPONSE',
            502,
            true,
          );
        }

        const detectedRaw =
          typeof parsed.detectedLanguage === 'string' && parsed.detectedLanguage.trim()
            ? parsed.detectedLanguage.trim().toLowerCase()
            : normalizedSource.code;

        return {
          detectedLanguage: detectedRaw.slice(0, 12),
          translatedText,
          latencyMs: Date.now() - startedAt,
        };
      } catch (err) {
        const mapped = mapGeminiSdkError(err, effectiveTimeoutMs);
        if (mapped.retryable && attempt < maxAttempts) {
          await new Promise((resolve) => setTimeout(resolve, 400));
          continue;
        }
        throw mapped;
      }
    }

    throw new TranslationError('Google Gemini translation failed.', 'PROVIDER_ERROR', 502);
  }
}

export function getTranslationProvider(_providerName?: string): TranslationProvider {
  return new GeminiTranslationProvider();
}

export function formatTranslationDisplay(
  original: string,
  translated: string,
  sourceLanguage: string,
  targetLanguage: string,
  mode: string,
): string {
  if (mode === 'translation_only') {
    return translated;
  }
  return `${original}\n\n[${sourceLanguage.toUpperCase()} -> ${targetLanguage.toUpperCase()}]\n${translated}`;
}

async function recordTranslationUsageEvent(params: {
  chatId: number;
  dataSource: 'gemini_api' | 'gemini_cache';
  characterCount: number;
  status: 'success' | 'cached' | 'error';
  latencyMs: number;
  sourceLanguage: string;
  targetLanguage: string;
  endpointHost?: string;
  errorCode?: string;
  errorMessage?: string;
}): Promise<void> {
  try {
    await db.insert(analyticsEvents).values({
      chatId: params.chatId,
      eventType: 'gemini_translation_api',
      dataSource: params.dataSource,
      metricValue: params.characterCount,
      metadata: {
        provider: 'gemini',
        model: GEMINI_TRANSLATION_MODEL,
        endpointHost: params.endpointHost || 'generativelanguage.googleapis.com',
        status: params.status,
        cachedHit: params.dataSource === 'gemini_cache',
        latencyMs: params.latencyMs,
        sourceLanguage: params.sourceLanguage,
        targetLanguage: params.targetLanguage,
        errorCode: params.errorCode ?? null,
        errorMessage: params.errorMessage ? params.errorMessage.slice(0, 200) : null,
      },
      expiresAt: new Date(Date.now() + 90 * 86400 * 1000),
    });
  } catch (err) {
    logger.warn('translation', 'Failed to record translation API usage event', {
      chatId: params.chatId,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export async function getTranslationUsageStats(chatId: number): Promise<TranslationUsageStats> {
  let endpoint = DEFAULT_GEMINI_TRANSLATION_ENDPOINT;
  try {
    endpoint = getGeminiTranslationConfig().endpoint;
  } catch {
    endpoint = DEFAULT_GEMINI_TRANSLATION_ENDPOINT;
  }

  const rows = await db
    .select()
    .from(analyticsEvents)
    .where(and(eq(analyticsEvents.chatId, chatId), eq(analyticsEvents.eventType, 'gemini_translation_api')))
    .orderBy(desc(analyticsEvents.createdAt))
    .limit(500);

  let liveApiCalls = 0;
  let cacheHits = 0;
  let failedCalls = 0;
  let totalCharacters = 0;
  let latencySum = 0;
  let latencyCount = 0;
  let lastError: string | null = null;

  for (const row of rows) {
    const meta = (row.metadata || {}) as Record<string, unknown>;
    const status = String(meta['status'] || '');
    const latency = Number(meta['latencyMs']);

    if (status === 'cached' || row.dataSource === 'gemini_cache') {
      cacheHits += 1;
    } else if (status === 'error') {
      failedCalls += 1;
      if (!lastError && typeof meta['errorMessage'] === 'string') {
        lastError = meta['errorMessage'];
      }
    } else {
      liveApiCalls += 1;
      if (Number.isFinite(latency) && latency >= 0) {
        latencySum += latency;
        latencyCount += 1;
      }
    }
    totalCharacters += Number(row.metricValue || 0);
  }

  return {
    totalRequests: rows.length,
    liveApiCalls,
    cacheHits,
    failedCalls,
    totalCharacters,
    avgLatencyMs: latencyCount > 0 ? Math.round(latencySum / latencyCount) : 0,
    lastUsedAt: rows[0]?.createdAt ? new Date(rows[0].createdAt).toISOString() : null,
    lastError,
    model: GEMINI_TRANSLATION_MODEL,
    endpoint,
  };
}

export async function verifyGeminiTranslationIntegration(): Promise<TranslationVerificationResult> {
  const startedAt = Date.now();
  let config: GeminiTranslationConfig;
  try {
    config = getGeminiTranslationConfig();
  } catch (err) {
    const te = mapGeminiSdkError(err, DEFAULT_TRANSLATION_TIMEOUT_MS);
    return {
      ok: false,
      configured: false,
      keySource: 'missing',
      endpoint: DEFAULT_GEMINI_TRANSLATION_ENDPOINT,
      model: GEMINI_TRANSLATION_MODEL,
      latencyMs: Date.now() - startedAt,
      errorCode: te.code,
      error: te.message,
    };
  }

  if (!config.configured) {
    return {
      ok: false,
      configured: false,
      keySource: 'missing',
      endpoint: config.endpoint,
      model: config.model,
      latencyMs: Date.now() - startedAt,
      errorCode: 'CONFIG_ERROR',
      error: 'TRANSLATION_PROVIDER_API_KEY is not configured on the server.',
    };
  }

  const provider = new GeminiTranslationProvider();
  try {
    const probe = await provider.translate('Hello @afxguard https://t.me/afxguard ✅', 'auto', 'es', {
      timeoutMs: Math.min(config.timeoutMs, 8000),
    });
    return {
      ok: true,
      configured: true,
      keySource: config.keySource,
      endpoint: config.endpoint,
      model: config.model,
      latencyMs: probe.latencyMs,
      detectedLanguage: probe.detectedLanguage,
      sampleTranslatedText: probe.translatedText,
    };
  } catch (err) {
    const te = mapGeminiSdkError(err, config.timeoutMs);
    return {
      ok: false,
      configured: true,
      keySource: config.keySource,
      endpoint: config.endpoint,
      model: config.model,
      latencyMs: Date.now() - startedAt,
      errorCode: te.code,
      error: te.message,
    };
  }
}

export async function translateChatText(params: {
  chatId: number;
  text: string;
  targetLanguage?: string;
  sourceLanguage?: string;
  displayMode?: string;
}): Promise<TranslationResult> {
  const settingsRows = await db
    .select()
    .from(translationSettings)
    .where(eq(translationSettings.chatId, params.chatId))
    .limit(1);

  const settings = settingsRows[0];
  const rawTarget = params.targetLanguage || settings?.targetLanguage || 'en';
  const normalizedTarget = normalizeLanguageInput(rawTarget);
  const rawSource = params.sourceLanguage || (settings?.autoDetect === false ? settings.sourceLanguage : 'auto') || 'auto';
  const normalizedSource =
    rawSource.trim().toLowerCase() === 'auto' ? { code: 'auto', name: 'Auto-Detect' } : normalizeLanguageInput(rawSource);
  const displayMode = params.displayMode || settings?.displayMode || 'bilingual';

  const sourceHash = sha256Hex(`gemini:${normalizedSource.code}:${normalizedTarget.code}:${params.text}`);

  // 1. Check translation cache in PostgreSQL
  const cacheStart = Date.now();
  const cached = await db
    .select()
    .from(translationHistory)
    .where(
      and(
        eq(translationHistory.chatId, params.chatId),
        eq(translationHistory.sourceHash, sourceHash),
        eq(translationHistory.targetLanguage, normalizedTarget.code),
        eq(translationHistory.provider, 'gemini'),
      ),
    )
    .limit(1);

  if (cached.length > 0) {
    const hit = cached[0];
    const cacheLatency = Date.now() - cacheStart;
    await recordTranslationUsageEvent({
      chatId: params.chatId,
      dataSource: 'gemini_cache',
      characterCount: params.text.length,
      status: 'cached',
      latencyMs: cacheLatency,
      sourceLanguage: hit.sourceLanguage,
      targetLanguage: hit.targetLanguage,
    });
    return {
      sourceLanguage: hit.sourceLanguage,
      targetLanguage: hit.targetLanguage,
      translatedText: hit.translatedText,
      formattedOutput: formatTranslationDisplay(
        params.text,
        hit.translatedText,
        hit.sourceLanguage,
        normalizedTarget.code,
        displayMode,
      ),
      provider: 'gemini',
      model: GEMINI_TRANSLATION_MODEL,
      latencyMs: cacheLatency,
      cachedHit: true,
    };
  }

  // 2. Execute Official Google Gemini API translation
  const config = getGeminiTranslationConfig();
  const provider = new GeminiTranslationProvider();
  let result: { detectedLanguage: string; translatedText: string; latencyMs: number };

  try {
    result = await provider.translate(params.text, normalizedSource.code, normalizedTarget.code);
  } catch (err) {
    const te = mapGeminiSdkError(err, config.timeoutMs);
    await recordTranslationUsageEvent({
      chatId: params.chatId,
      dataSource: 'gemini_api',
      characterCount: params.text.length,
      status: 'error',
      latencyMs: 0,
      sourceLanguage: normalizedSource.code,
      targetLanguage: normalizedTarget.code,
      endpointHost: config.endpointHost,
      errorCode: te.code,
      errorMessage: te.message,
    });
    logger.warn('translation', 'Google Gemini translation failed', {
      chatId: params.chatId,
      errorCode: te.code,
      message: te.message,
    });
    throw te;
  }

  // Determine retention expiration
  const csRows = await db.select().from(chatSettings).where(eq(chatSettings.chatId, params.chatId)).limit(1);
  const retentionDays = csRows[0]?.dataRetentionDays ?? 30;
  const expiresAt = new Date(Date.now() + retentionDays * 86400 * 1000);

  await Promise.all([
    db.insert(translationHistory).values({
      chatId: params.chatId,
      sourceHash,
      sourceLanguage: result.detectedLanguage,
      targetLanguage: normalizedTarget.code,
      sourceText: params.text.slice(0, 1000),
      translatedText: result.translatedText,
      provider: 'gemini',
      cachedHit: false,
      characterCount: params.text.length,
      expiresAt,
    }),
    recordTranslationUsageEvent({
      chatId: params.chatId,
      dataSource: 'gemini_api',
      characterCount: params.text.length,
      status: 'success',
      latencyMs: result.latencyMs,
      sourceLanguage: result.detectedLanguage,
      targetLanguage: normalizedTarget.code,
      endpointHost: config.endpointHost,
    }),
  ]);

  logger.info('translation', 'Translated text via Google Gemini API', {
    chatId: params.chatId,
    model: config.model,
    latencyMs: result.latencyMs,
    sourceLanguage: result.detectedLanguage,
    targetLanguage: normalizedTarget.code,
  });

  return {
    sourceLanguage: result.detectedLanguage,
    targetLanguage: normalizedTarget.code,
    translatedText: result.translatedText,
    formattedOutput: formatTranslationDisplay(
      params.text,
      result.translatedText,
      result.detectedLanguage,
      normalizedTarget.code,
      displayMode,
    ),
    provider: 'gemini',
    model: config.model,
    latencyMs: result.latencyMs,
    cachedHit: false,
  };
}
