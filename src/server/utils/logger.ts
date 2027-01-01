const REDACT_KEYS = new Set([
  'token',
  'botToken',
  'telegramBotToken',
  'apiKey',
  'geminiApiKey',
  'password',
  'secret',
  'authorization',
  'encryptedCredentials',
  'encryptedSecrets',
  'cookie',
]);

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 5) return '[truncated]';
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    // Mask Telegram bot tokens shaped like 123456:ABC...
    return value.replace(/\b\d{6,12}:[A-Za-z0-9_-]{20,}\b/g, '[REDACTED_BOT_TOKEN]');
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (REDACT_KEYS.has(k) || k.toLowerCase().includes('secret') || k.toLowerCase().includes('token')) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = sanitizeValue(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export function logEvent(level: LogLevel, module: string, message: string, meta?: Record<string, unknown>) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    module,
    message,
    ...(meta ? { meta: sanitizeValue(meta) } : {}),
  };
  const line = JSON.stringify(entry);
  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }
}

export const logger = {
  info: (module: string, message: string, meta?: Record<string, unknown>) => logEvent('info', module, message, meta),
  warn: (module: string, message: string, meta?: Record<string, unknown>) => logEvent('warn', module, message, meta),
  error: (module: string, message: string, meta?: Record<string, unknown>) => logEvent('error', module, message, meta),
  debug: (module: string, message: string, meta?: Record<string, unknown>) => logEvent('debug', module, message, meta),
};
