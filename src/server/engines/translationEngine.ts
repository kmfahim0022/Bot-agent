import { GoogleGenAI } from '@google/genai';
import { and, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { chatSettings, translationHistory, translationSettings } from '../../db/schema.ts';
import { sha256Hex } from '../utils/crypto.ts';
import { logger } from '../utils/logger.ts';
import { withExponentialBackoff } from '../utils/retry.ts';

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

export interface TranslationResult {
  sourceLanguage: string;
  targetLanguage: string;
  translatedText: string;
  formattedOutput: string;
  provider: string;
  cachedHit: boolean;
}

export interface TranslationProvider {
  name: string;
  isConfigured(): boolean;
  translate(text: string, sourceLanguage: string, targetLanguage: string): Promise<{ detectedLanguage: string; translatedText: string }>;
}

class GeminiTranslationProvider implements TranslationProvider {
  name = 'gemini';

  isConfigured(): boolean {
    const key = process.env['GEMINI_API_KEY'];
    return Boolean(key && key !== 'MY_GEMINI_API_KEY');
  }

  async translate(text: string, sourceLanguage: string, targetLanguage: string) {
    const apiKey = process.env['GEMINI_API_KEY'];
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      throw new Error('Gemini API key is not configured for translation.');
    }
    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });

    const targetLangName = SUPPORTED_LANGUAGES.find((l) => l.code === targetLanguage)?.name || targetLanguage;
    const sourcePrompt = sourceLanguage === 'auto' ? 'Detect the source language automatically' : `Source language is ${sourceLanguage}`;

    const interaction = await withExponentialBackoff(() =>
      ai.interactions.create({
        model: 'gemini-helium',
        system_instruction: `You are a precise multilingual translator. ${sourcePrompt} and translate accurately into ${targetLangName} (${targetLanguage}). Preserve formatting, mentions (@user), links, and emojis.`,
        input: text.slice(0, 4000),
        store: false,
        response_format: {
          type: 'text',
          mime_type: 'application/json',
          schema: {
            type: 'object',
            properties: {
              detectedLanguage: { type: 'string', description: 'ISO 639-1 two-letter language code of source text' },
              translatedText: { type: 'string', description: 'Translated text in target language' },
            },
            required: ['detectedLanguage', 'translatedText'],
          },
        },
      }),
    );

    const parsed = JSON.parse(interaction.output_text?.trim() || '{}') as {
      detectedLanguage?: string;
      translatedText?: string;
    };
    return {
      detectedLanguage: (parsed.detectedLanguage || sourceLanguage || 'auto').toLowerCase().slice(0, 8),
      translatedText: parsed.translatedText || text,
    };
  }
}

class LibreTranslateProvider implements TranslationProvider {
  name = 'libretranslate';

  private validateEndpoint(rawUrl: string): URL {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      throw new Error('Translation provider URL must use http or https.');
    }
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.')
    ) {
      throw new Error('Private or loopback translation endpoints are blocked.');
    }
    return parsed;
  }

  isConfigured(): boolean {
    return Boolean(process.env['TRANSLATION_PROVIDER_URL']);
  }

  async translate(text: string, sourceLanguage: string, targetLanguage: string) {
    const rawUrl = process.env['TRANSLATION_PROVIDER_URL'];
    if (!rawUrl) {
      throw new Error('TRANSLATION_PROVIDER_URL is not configured.');
    }
    const endpoint = this.validateEndpoint(rawUrl);
    const res = await fetch(`${endpoint.origin}${endpoint.pathname.replace(/\/$/, '')}/translate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        q: text.slice(0, 4000),
        source: sourceLanguage === 'auto' ? 'auto' : sourceLanguage,
        target: targetLanguage,
        format: 'text',
        api_key: process.env['TRANSLATION_PROVIDER_API_KEY'] || undefined,
      }),
    });
    if (!res.ok) {
      throw new Error(`Translation provider HTTP ${res.status}`);
    }
    const data = (await res.json()) as {
      translatedText?: string;
      detectedLanguage?: { language?: string };
    };
    return {
      detectedLanguage: data.detectedLanguage?.language || sourceLanguage,
      translatedText: data.translatedText || text,
    };
  }
}

export function getTranslationProvider(providerName: string): TranslationProvider {
  if (providerName === 'libretranslate') {
    return new LibreTranslateProvider();
  }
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

export async function translateChatText(params: {
  chatId: number;
  text: string;
  targetLanguage?: string;
  sourceLanguage?: string;
  displayMode?: string;
  providerOverride?: string;
}): Promise<TranslationResult> {
  const settingsRows = await db
    .select()
    .from(translationSettings)
    .where(eq(translationSettings.chatId, params.chatId))
    .limit(1);

  const settings = settingsRows[0];
  const targetLang = params.targetLanguage || settings?.targetLanguage || 'en';
  const sourceLang = params.sourceLanguage || settings?.sourceLanguage || 'auto';
  const displayMode = params.displayMode || settings?.displayMode || 'bilingual';
  const providerName = params.providerOverride || settings?.provider || 'gemini';

  const sourceHash = sha256Hex(`${sourceLang}:${targetLang}:${params.text}`);

  // 1. Check translation cache in PostgreSQL
  const cached = await db
    .select()
    .from(translationHistory)
    .where(
      and(
        eq(translationHistory.chatId, params.chatId),
        eq(translationHistory.sourceHash, sourceHash),
        eq(translationHistory.targetLanguage, targetLang),
      ),
    )
    .limit(1);

  if (cached.length > 0) {
    const hit = cached[0];
    return {
      sourceLanguage: hit.sourceLanguage,
      targetLanguage: hit.targetLanguage,
      translatedText: hit.translatedText,
      formattedOutput: formatTranslationDisplay(params.text, hit.translatedText, hit.sourceLanguage, targetLang, displayMode),
      provider: hit.provider,
      cachedHit: true,
    };
  }

  // 2. Execute external provider
  const provider = getTranslationProvider(providerName);
  const result = await provider.translate(params.text, sourceLang, targetLang);

  // Determine retention expiration
  const csRows = await db.select().from(chatSettings).where(eq(chatSettings.chatId, params.chatId)).limit(1);
  const retentionDays = csRows[0]?.dataRetentionDays ?? 30;
  const expiresAt = new Date(Date.now() + retentionDays * 86400 * 1000);

  await db.insert(translationHistory).values({
    chatId: params.chatId,
    sourceHash,
    sourceLanguage: result.detectedLanguage,
    targetLanguage: targetLang,
    sourceText: params.text.slice(0, 1000),
    translatedText: result.translatedText,
    provider: provider.name,
    cachedHit: false,
    characterCount: params.text.length,
    expiresAt,
  });

  logger.info('translation', 'Translated text', {
    chatId: params.chatId,
    provider: provider.name,
    sourceLanguage: result.detectedLanguage,
    targetLanguage: targetLang,
  });

  return {
    sourceLanguage: result.detectedLanguage,
    targetLanguage: targetLang,
    translatedText: result.translatedText,
    formattedOutput: formatTranslationDisplay(params.text, result.translatedText, result.detectedLanguage, targetLang, displayMode),
    provider: provider.name,
    cachedHit: false,
  };
}
