import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth';
import { round2 } from '../services/rateEngine';

function csvEscape(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function createWalletRouter(db: DatabaseClient): Router {
  const router = Router();

  router.get('/wallet', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: riders do not have a merchant wallet' });
      return;
    }

    if (user.role === 'MERCHANT') {
      const account = db.queryOne<{ wallet_balance: number }>(
        'SELECT wallet_balance FROM users WHERE id = ?',
        [user.sub]
      );
      const txs = db
        .queryAll(
          `SELECT id, merchant_id, awb_number, tx_type, amount, balance_after, notes, created_at
           FROM wallet_transactions
           WHERE merchant_id = ?
           ORDER BY created_at DESC, id DESC`,
          [user.sub]
        )
        .map((t) => ({
          id: Number(t.id),
          merchantId: Number(t.merchant_id),
          awbNumber: t.awb_number ? String(t.awb_number) : null,
          txType: String(t.tx_type),
          amount: Number(t.amount),
          balanceAfter: Number(t.balance_after),
          notes: String(t.notes),
          createdAt: String(t.created_at),
        }));

      res.json({
        walletBalance: account ? Number(account.wallet_balance) : 0,
        transactions: txs,
      });
      return;
    }

    // ADMIN view
    const filterMerchantId = req.query.merchantId ? Number(req.query.merchantId) : null;
    const summaryRow = db.queryOne<{ total_balance: number }>(
      "SELECT COALESCE(SUM(wallet_balance), 0) AS total_balance FROM users WHERE role = 'MERCHANT'"
    );

    const txs = db
      .queryAll(
        `SELECT wt.id, wt.merchant_id, u.company_name AS merchant_company, wt.awb_number,
                wt.tx_type, wt.amount, wt.balance_after, wt.notes, wt.created_at
         FROM wallet_transactions wt
         INNER JOIN users u ON u.id = wt.merchant_id
         ${filterMerchantId ? 'WHERE wt.merchant_id = ?' : ''}
         ORDER BY wt.created_at DESC, wt.id DESC`,
        filterMerchantId ? [filterMerchantId] : []
      )
      .map((t) => ({
        id: Number(t.id),
        merchantId: Number(t.merchant_id),
        merchantCompany: String(t.merchant_company),
        awbNumber: t.awb_number ? String(t.awb_number) : null,
        txType: String(t.tx_type),
        amount: Number(t.amount),
        balanceAfter: Number(t.balance_after),
        notes: String(t.notes),
        createdAt: String(t.created_at),
      }));

    res.json({
      walletBalance: summaryRow ? Number(summaryRow.total_balance) : 0,
      transactions: txs,
    });
  });

  router.post('/wallet/recharge', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: riders cannot recharge wallet' });
      return;
    }

    const amount = Number(req.body?.amount);
    if (!Number.isFinite(amount) || amount <= 0 || amount > 1000000) {
      res.status(400).json({ error: 'Recharge amount must be between ₹1 and ₹10,00,000' });
      return;
    }

    const targetMerchantId =
      user.role === 'MERCHANT' ? user.sub : Number(req.body?.merchantId ?? 0);
    if (!Number.isInteger(targetMerchantId) || targetMerchantId <= 0) {
      res.status(400).json({ error: 'Valid merchantId is required' });
      return;
    }

    const notes =
      typeof req.body?.notes === 'string' && req.body.notes.trim()
        ? req.body.notes.trim()
        : 'Online wallet top-up';

    const roundedAmount = round2(amount);

    const outcome = db.transaction(() => {
      const merchant = db.queryOne<{ id: number; role: string; wallet_balance: number }>(
        'SELECT id, role, wallet_balance FROM users WHERE id = ?',
        [targetMerchantId]
      );
      if (!merchant || merchant.role !== 'MERCHANT') {
        return null;
      }

      const newBalance = round2(Number(merchant.wallet_balance) + roundedAmount);
      db.run('UPDATE users SET wallet_balance = ? WHERE id = ?', [newBalance, targetMerchantId]);

      const txRes = db.run(
        `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes)
         VALUES (?, NULL, 'RECHARGE', ?, ?, ?)`,
        [targetMerchantId, roundedAmount, newBalance, notes]
      );

      const txRow = db.queryOne(
        'SELECT id, merchant_id, awb_number, tx_type, amount, balance_after, notes, created_at FROM wallet_transactions WHERE id = ?',
        [txRes.lastInsertRowid]
      )!;

      return {
        walletBalance: newBalance,
        transaction: {
          id: Number(txRow.id),
          merchantId: Number(txRow.merchant_id),
          awbNumber: null,
          txType: String(txRow.tx_type),
          amount: Number(txRow.amount),
          balanceAfter: Number(txRow.balance_after),
          notes: String(txRow.notes),
          createdAt: String(txRow.created_at),
        },
      };
    });

    if (!outcome) {
      res.status(404).json({ error: 'Merchant account not found' });
      return;
    }

    res.json(outcome);
  });

  router.get('/wallet/export.csv', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden' });
      return;
    }

    const rows =
      user.role === 'MERCHANT'
        ? db.queryAll(
            `SELECT id, created_at, tx_type, awb_number, amount, balance_after, notes
             FROM wallet_transactions
             WHERE merchant_id = ?
             ORDER BY created_at DESC, id DESC`,
            [user.sub]
          )
        : db.queryAll(
            `SELECT id, created_at, tx_type, awb_number, amount, balance_after, notes
             FROM wallet_transactions
             ORDER BY created_at DESC, id DESC`
          );

    const header = 'id,created_at,tx_type,awb_number,amount,balance_after,notes';
    const lines = rows.map((r) =>
      [
        csvEscape(Number(r.id)),
        csvEscape(String(r.created_at)),
        csvEscape(String(r.tx_type)),
        csvEscape(r.awb_number ? String(r.awb_number) : ''),
        csvEscape(Number(r.amount).toFixed(2)),
        csvEscape(Number(r.balance_after).toFixed(2)),
        csvEscape(String(r.notes)),
      ].join(',')
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="parceltrack-wallet-ledger.csv"');
    res.send([header, ...lines].join('\n'));
  });

  return router;
}
