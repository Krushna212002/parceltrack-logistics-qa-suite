import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { AUTH_COOKIE_NAME, AuthenticatedRequest, requireAuth } from '../middleware/auth';
import { hashPassword, signJwt, UserRole, verifyPassword } from '../utils/crypto';

interface UserRow {
  id: number;
  name: string;
  email: string;
  password_hash: string;
  role: UserRole;
  company_name: string;
  hub_name: string;
  city: string;
  wallet_balance: number;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function createAuthRouter(db: DatabaseClient): Router {
  const router = Router();

  router.post('/register', (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const companyName = typeof req.body?.companyName === 'string' ? req.body.companyName.trim() : '';
    const city = typeof req.body?.city === 'string' ? req.body.city.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!name || !companyName || !city || !email || !password) {
      res.status(400).json({
        error: 'Name, companyName, city, email, and password are required',
      });
      return;
    }

    if (!EMAIL_REGEX.test(email)) {
      res.status(400).json({ error: 'Please provide a valid email address' });
      return;
    }

    if (password.length < 6) {
      res.status(400).json({ error: 'Password must be at least 6 characters long' });
      return;
    }

    const existing = db.queryOne('SELECT id FROM users WHERE LOWER(email) = ?', [email]);
    if (existing) {
      res.status(409).json({ error: 'Email already registered' });
      return;
    }

    const openingWallet = 10000;
    const hubName = `${city} Hub`;
    const passwordHash = hashPassword(password);

    const createdUser = db.transaction(() => {
      const insertRes = db.run(
        `INSERT INTO users (name, email, password_hash, role, company_name, hub_name, city, wallet_balance)
         VALUES (?, ?, ?, 'MERCHANT', ?, ?, ?, ?)`,
        [name, email, passwordHash, companyName, hubName, city, openingWallet]
      );
      const userId = insertRes.lastInsertRowid;

      db.run(
        `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes)
         VALUES (?, NULL, 'RECHARGE', ?, ?, ?)`,
        [userId, openingWallet, openingWallet, 'Opening merchant signup wallet credit']
      );

      return db.queryOne(
        `SELECT id, name, email, role, company_name, hub_name, city, wallet_balance, created_at
         FROM users WHERE id = ?`,
        [userId]
      )!;
    });

    res.status(201).json({
      user: {
        id: Number(createdUser.id),
        name: String(createdUser.name),
        email: String(createdUser.email),
        role: 'MERCHANT' as UserRole,
        companyName: String(createdUser.company_name),
        hubName: String(createdUser.hub_name),
        city: String(createdUser.city),
        walletBalance: Number(createdUser.wallet_balance),
        createdAt: String(createdUser.created_at),
      },
    });
  });

  router.post('/login', (req, res) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password) {
      res.status(400).json({ error: 'Email and password are required' });
      return;
    }

    const user = db.queryOne(
      `SELECT id, name, email, password_hash, role, company_name, hub_name, city, wallet_balance
       FROM users WHERE LOWER(email) = ?`,
      [email]
    ) as UserRow | undefined;

    if (!user || !verifyPassword(password, user.password_hash)) {
      res.status(401).json({ error: 'Invalid email or password' });
      return;
    }

    const token = signJwt({
      sub: Number(user.id),
      email: user.email,
      name: user.name,
      role: user.role,
      companyName: user.company_name,
      hubName: user.hub_name,
      city: user.city,
    });

    res.cookie(AUTH_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 24 * 60 * 60 * 1000,
    });

    res.json({
      token,
      user: {
        id: Number(user.id),
        name: user.name,
        email: user.email,
        role: user.role,
        companyName: user.company_name,
        hubName: user.hub_name,
        city: user.city,
        walletBalance: Number(user.wallet_balance),
      },
    });
  });

  router.post('/logout', (_req, res) => {
    res.clearCookie(AUTH_COOKIE_NAME, { path: '/' });
    res.json({ ok: true });
  });

  router.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = db.queryOne(
      `SELECT id, name, email, role, company_name, hub_name, city, wallet_balance
       FROM users WHERE id = ?`,
      [req.user!.sub]
    );

    if (!user) {
      res.status(401).json({ error: 'User account not found' });
      return;
    }

    res.json({
      user: {
        id: Number(user.id),
        name: String(user.name),
        email: String(user.email),
        role: String(user.role) as UserRole,
        companyName: String(user.company_name),
        hubName: String(user.hub_name),
        city: String(user.city),
        walletBalance: Number(user.wallet_balance),
      },
    });
  });

  return router;
}
