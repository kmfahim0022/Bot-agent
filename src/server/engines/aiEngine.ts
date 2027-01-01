import { GoogleGenAI } from '@google/genai';
import { logger } from '../utils/logger.ts';
import { withExponentialBackoff } from '../utils/retry.ts';

function getAiClient(): GoogleGenAI | null {
  const apiKey = process.env['GEMINI_API_KEY'];
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
  });
}

export function isAiConfigured(): boolean {
  const apiKey = process.env['GEMINI_API_KEY'];
  return Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
}

export interface AiModerationClassification {
  isSpam: boolean;
  isThreat: boolean;
  category: 'clean' | 'spam' | 'harassment' | 'violence_threat' | 'scam';
  confidence: number;
  needsHumanReview: boolean;
  reasoning: string;
}

export async function classifyMessageWithAi(text: string): Promise<AiModerationClassification> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }

  const interaction = await withExponentialBackoff(() =>
    ai.interactions.create({
      model: 'gemini-helium',
      system_instruction:
        'You are a strict, fair community moderation classifier for Telegram groups. Distinguish real credible violent threats, targeted harassment, scams, and spam from ordinary news reporting, historical/educational discussion, or casual conversation. Whenever context is ambiguous or confidence is below 85, set needsHumanReview=true.',
      input: `Analyze this Telegram message for spam, scam, harassment, or credible violent threat:\n\n${text.slice(0, 2000)}`,
      store: false,
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            isSpam: { type: 'boolean' },
            isThreat: { type: 'boolean' },
            category: { type: 'string' },
            confidence: { type: 'integer' },
            needsHumanReview: { type: 'boolean' },
            reasoning: { type: 'string' },
          },
          required: ['isSpam', 'isThreat', 'category', 'confidence', 'needsHumanReview', 'reasoning'],
        },
      },
    }),
  );

  const raw = interaction.output_text?.trim() || '{}';
  try {
    const parsed = JSON.parse(raw) as AiModerationClassification;
    const confidence = Math.max(0, Math.min(100, Number(parsed.confidence) || 50));
    return {
      isSpam: Boolean(parsed.isSpam),
      isThreat: Boolean(parsed.isThreat),
      category: (['clean', 'spam', 'harassment', 'violence_threat', 'scam'].includes(parsed.category)
        ? parsed.category
        : 'clean') as AiModerationClassification['category'],
      confidence,
      needsHumanReview: Boolean(parsed.needsHumanReview) || confidence < 85,
      reasoning: String(parsed.reasoning || 'Classified by AI moderation assistant.'),
    };
  } catch (err) {
    logger.warn('aiEngine', 'Failed to parse AI moderation JSON', { error: String(err) });
    return {
      isSpam: false,
      isThreat: false,
      category: 'clean',
      confidence: 0,
      needsHumanReview: true,
      reasoning: 'Unable to parse AI classification; queued for human review.',
    };
  }
}

export async function runAiAssistantTask(params: {
  task:
    | 'summarize_messages'
    | 'rewrite_content'
    | 'correct_grammar'
    | 'generate_caption'
    | 'generate_hashtags'
    | 'generate_welcome'
    | 'answer_faq'
    | 'summarize_report'
    | 'explain_moderation';
  input: string;
  context?: string;
  language?: string;
  tone?: string;
}): Promise<{ output: string; model: string }> {
  const ai = getAiClient();
  if (!ai) {
    throw new Error('GEMINI_API_KEY is not configured in Settings > Secrets.');
  }

  const instructions: Record<typeof params.task, string> = {
    summarize_messages: 'Summarize the key points, questions, and action items from these community messages concisely.',
    rewrite_content: `Rewrite the following Telegram post cleanly and engagingly in a ${params.tone || 'professional'} tone.`,
    correct_grammar: 'Correct grammar, spelling, and punctuation while preserving the original meaning and formatting.',
    generate_caption: `Write a clear, high-engagement Telegram channel caption in ${params.language || 'English'} for this topic.`,
    generate_hashtags: 'Generate 5 to 8 relevant, concise Telegram hashtags for this post, separated by spaces.',
    generate_welcome: `Write a warm, clear Telegram group welcome message in a ${params.tone || 'welcoming'} tone. Keep placeholders like {user} and {chat} if appropriate.`,
    answer_faq: 'Answer the member question accurately using only the provided community rules and context.',
    summarize_report: 'Summarize the moderation and security report events objectively, highlighting patterns and items requiring moderator review.',
    explain_moderation: 'Explain this moderation decision clearly and neutrally so a member or moderator understands which rule triggered it.',
  };

  const fullInput = params.context
    ? `Context:\n${params.context.slice(0, 3000)}\n\nRequest:\n${params.input.slice(0, 3000)}`
    : params.input.slice(0, 4000);

  const interaction = await withExponentialBackoff(() =>
    ai.interactions.create({
      model: 'gemini-helium',
      system_instruction: instructions[params.task],
      input: fullInput,
      store: false,
    }),
  );

  return {
    output: interaction.output_text?.trim() || '',
    model: 'gemini-helium',
  };
}
