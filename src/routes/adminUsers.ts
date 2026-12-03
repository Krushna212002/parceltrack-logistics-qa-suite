import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { requireAuth, requireRole } from '../middleware/auth';
import { round2 } from '../services/rateEngine';
import { hashPassword, UserRole } from '../utils/crypto';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ALLOWED_ROLES = new Set<UserRole>(['ADMIN', 'MERCHANT', 'RIDER']);

function formatUser(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    name: String(row.name),
    email: String(row.email),
    role: String(row.role) as UserRole,
    companyName: String(row.company_name),
    hubName: String(row.hub_name),
    city: String(row.city),
    walletBalance: Number(row.wallet_balance),
    createdAt: String(row.created_at),
  };
}

export function createAdminUsersRouter(db: DatabaseClient): Router {
  const router = Router();

  router.get('/admin/users', requireAuth, requireRole('ADMIN'), (_req, res) => {
    const rows = db.queryAll(
      `SELECT id, name, email, role, company_name, hub_name, city, wallet_balance, created_at
       FROM users
       ORDER BY id ASC`
    );
    res.json({ users: rows.map(formatUser) });
  });

  router.post('/admin/users', requireAuth, requireRole('ADMIN'), (req, res) => {
    const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const role = (
      typeof req.body?.role === 'string' ? req.body.role.trim().toUpperCase() : ''
    ) as UserRole;
    const city = typeof req.body?.city === 'string' && req.body.city.trim() ? req.body.city.trim() : 'Nashik';
    const companyInput = typeof req.body?.companyName === 'string' ? req.body.companyName.trim() : '';
    const hubInput = typeof req.body?.hubName === 'string' ? req.body.hubName.trim() : '';

    if (!name || !email || !password || !ALLOWED_ROLES.has(role)) {
      res.status(400).json({
        error: 'Valid name, email, password, and role (ADMIN, MERCHANT, or RIDER) are required',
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

    let walletBalance = 0;
    if (role === 'MERCHANT') {
      const requestedBal =
        req.body?.walletBalance !== undefined ? Number(req.body.walletBalance) : 10000;
      if (!Number.isFinite(requestedBal) || requestedBal < 0) {
        res.status(400).json({ error: 'Wallet balance must be a non-negative number' });
        return;
      }
      walletBalance = round2(requestedBal);
    }

    const companyName =
      companyInput ||
      (role === 'ADMIN'
        ? 'ParcelTrack Logistics Pvt Ltd'
        : role === 'RIDER'
          ? 'ParcelTrack Field Ops'
          : name);
    const hubName =
      hubInput || (role === 'MERCHANT' ? `${city} Hub` : 'Nashik Central Hub');
    const passwordHash = hashPassword(password);

    const created = db.transaction(() => {
      const ins = db.run(
        `INSERT INTO users (name, email, password_hash, role, company_name, hub_name, city, wallet_balance)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [name, email, passwordHash, role, companyName, hubName, city, walletBalance]
      );
      const userId = ins.lastInsertRowid;

      if (role === 'MERCHANT' && walletBalance > 0) {
        db.run(
          `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes)
           VALUES (?, NULL, 'RECHARGE', ?, ?, ?)`,
          [userId, walletBalance, walletBalance, 'Opening merchant wallet balance (Admin created)']
        );
      }

      return db.queryOne(
        `SELECT id, name, email, role, company_name, hub_name, city, wallet_balance, created_at
         FROM users WHERE id = ?`,
        [userId]
      )!;
    });

    res.status(201).json({ user: formatUser(created) });
  });

  return router;
}
