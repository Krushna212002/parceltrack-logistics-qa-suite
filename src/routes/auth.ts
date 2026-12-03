import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { AUTH_COOKIE_NAME, AuthenticatedRequest, requireAuth } from '../middleware/auth';
import { signJwt, UserRole, verifyPassword } from '../utils/crypto';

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

export function createAuthRouter(db: DatabaseClient): Router {
  const router = Router();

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
