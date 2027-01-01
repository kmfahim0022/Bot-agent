import 'dotenv/config';
import express from 'express';
import { apiRouter } from './routes/api.ts';

export function createApiApp(): express.Express {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '2mb' }));
  app.use('/api', apiRouter);
  return app;
}

const app = createApiApp();
export default app;
