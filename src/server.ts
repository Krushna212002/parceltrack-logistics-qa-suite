import cookieParser from 'cookie-parser';
import express, { NextFunction, Request, Response } from 'express';
import path from 'path';
import { getDb } from './db/database';
import { seedDatabase } from './db/seed';
import { createAdminUsersRouter } from './routes/adminUsers';
import { createAuthRouter } from './routes/auth';
import { createClaimsRouter } from './routes/claims';
import { createCodRouter } from './routes/cod';
import { createRatesRouter } from './routes/rates';
import { createShipmentsRouter } from './routes/shipments';
import { createTrackingRouter } from './routes/tracking';
import { createWalletRouter } from './routes/wallet';

const PORT = Number(process.env.PORT || 3100);

export async function createApp() {
  const db = await getDb();

  // Auto-seed on first run if users table is empty
  const userCount = db.queryOne<{ count: number }>('SELECT COUNT(*) AS count FROM users');
  if (!userCount || Number(userCount.count) === 0) {
    seedDatabase(db);
  }

  const app = express();
  app.use(express.json({ limit: '2mb' }));
  app.use(express.text({ type: ['text/csv', 'text/plain'], limit: '2mb' }));
  app.use(express.raw({ type: 'multipart/form-data', limit: '2mb' }));
  app.use(cookieParser());

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', service: 'parceltrack-oms', port: PORT });
  });

  app.use('/api/auth', createAuthRouter(db));
  app.use('/api', createAdminUsersRouter(db));
  app.use('/api', createRatesRouter(db));
  app.use('/api', createShipmentsRouter(db));
  app.use('/api', createCodRouter(db));
  app.use('/api', createClaimsRouter(db));
  app.use('/api', createWalletRouter(db));
  app.use('/api', createTrackingRouter(db));

  const publicDir = path.resolve(process.cwd(), 'public');
  app.use(express.static(publicDir));

  app.get('/', (_req, res) => {
    res.redirect('/login');
  });
  app.get('/login', (_req, res) => {
    res.sendFile(path.join(publicDir, 'login.html'));
  });
  app.get('/track', (_req, res) => {
    res.sendFile(path.join(publicDir, 'track.html'));
  });
  app.get('/dashboard', (_req, res) => {
    res.sendFile(path.join(publicDir, 'dashboard.html'));
  });

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found' });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error('Unhandled server error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

async function start() {
  const app = await createApp();
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`ParcelTrack OMS listening on http://127.0.0.1:${PORT}`);
  });
}

if (require.main === module) {
  start().catch((err) => {
    console.error('Failed to start ParcelTrack OMS:', err);
    process.exit(1);
  });
}
