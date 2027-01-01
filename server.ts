import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import { createApiApp } from './src/server/app.ts';
import { getBotInstance, initializeTelegramBotWebhook } from './src/server/bot/telegramBot.ts';
import { startAutomationScheduler, stopAutomationScheduler } from './src/server/engines/automationEngine.ts';
import { logger } from './src/server/utils/logger.ts';

const PORT = Number(process.env['PORT'] || 3000);
const isProduction = process.env['NODE_ENV'] === 'production';

async function startServer() {
  const app = createApiApp();

  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const server = app.listen(PORT, '0.0.0.0', () => {
    logger.info('server', `AFX GUARD listening on http://0.0.0.0:${PORT}`, {
      mode: isProduction ? 'production' : 'development',
    });
  });

  // Initialize optional env Telegram bot webhook
  void initializeTelegramBotWebhook(process.env['APP_URL']);

  // Start background automation scheduler only in long-lived Node runtime
  if (!process.env['VERCEL']) {
    startAutomationScheduler(getBotInstance);
  }

  const shutdown = (signal: string) => {
    logger.info('server', `Received ${signal}; shutting down gracefully`);
    stopAutomationScheduler();
    server.close(() => {
      logger.info('server', 'HTTP server closed');
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 8000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

if (!process.env['VERCEL']) {
  startServer().catch((err) => {
    logger.error('server', 'Fatal startup error', { error: String(err) });
    process.exit(1);
  });
}

export { createApiApp };
