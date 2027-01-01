export interface RetryOptions {
  maxAttempts?: number;
  baseDelayMs?: number;
  shouldRetry?: (err: unknown) => boolean;
}

function defaultShouldRetry(err: unknown): boolean {
  if (!err || typeof err !== 'object') return true;
  const anyErr = err as Record<string, unknown>;
  const code = Number(anyErr['status'] ?? anyErr['statusCode'] ?? (anyErr['response'] as Record<string, unknown> | undefined)?.['error_code']);
  // Never retry client auth, permission, validation, or not-found errors
  if (code === 400 || code === 401 || code === 403 || code === 404) {
    return false;
  }
  return true;
}

export async function withExponentialBackoff<T>(
  fn: () => Promise<T>,
  options: RetryOptions = {},
): Promise<T> {
  const maxAttempts = Math.min(Math.max(options.maxAttempts ?? 3, 1), 3);
  const baseDelayMs = Math.max(options.baseDelayMs ?? 500, 500);
  const shouldRetry = options.shouldRetry ?? defaultShouldRetry;

  let lastError: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt >= maxAttempts || !shouldRetry(err)) {
        throw err;
      }
      // Respect Telegram 429 retry_after if present
      let retryAfterMs = 0;
      if (err && typeof err === 'object') {
        const anyErr = err as Record<string, unknown>;
        const params = (anyErr['response'] as Record<string, unknown> | undefined)?.['parameters'] as Record<string, unknown> | undefined;
        if (params && typeof params['retry_after'] === 'number') {
          retryAfterMs = Math.min(params['retry_after'] * 1000, 15000);
        }
      }
      const jitter = Math.floor(Math.random() * 250);
      const delay = Math.max(retryAfterMs, baseDelayMs * Math.pow(2, attempt - 1) + jitter);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastError;
}
