import crypto from 'crypto';
import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth';
import { round2 } from '../services/rateEngine';
import { HttpError } from '../services/shipmentService';

function generateBatchCode(db: DatabaseClient): string {
  for (let i = 0; i < 15; i += 1) {
    const code = `CODB-2026-${crypto.randomInt(100000, 1000000)}`;
    const existing = db.queryOne('SELECT id FROM cod_batches WHERE batch_code = ?', [code]);
    if (!existing) return code;
  }
  return `CODB-2026-${String(Date.now()).slice(-6)}`;
}

export function createCodRouter(db: DatabaseClient): Router {
  const router = Router();

  router.get('/cod/pending', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: riders cannot access COD remittance ledger' });
      return;
    }

    const whereMerchant = user.role === 'MERCHANT' ? 'AND s.merchant_id = ?' : '';
    const params = user.role === 'MERCHANT' ? [user.sub] : [];

    const rows = db.queryAll(
      `SELECT
        s.id, s.awb_number, s.merchant_id, u.company_name AS merchant_company,
        s.dest_pincode, dp.city AS dest_city, s.receiver_name,
        s.cod_amount, s.updated_at AS delivered_at
      FROM shipments s
      INNER JOIN users u ON u.id = s.merchant_id
      INNER JOIN pincode_zones dp ON dp.pincode = s.dest_pincode
      WHERE s.payment_mode = 'COD'
        AND s.status = 'DELIVERED'
        AND s.cod_settled = 0
        ${whereMerchant}
      ORDER BY s.updated_at DESC, s.id DESC`,
      params
    );

    const pendingShipments = rows.map((r) => ({
      id: Number(r.id),
      awbNumber: String(r.awb_number),
      merchantId: Number(r.merchant_id),
      merchantCompany: String(r.merchant_company),
      destPincode: String(r.dest_pincode),
      destCity: String(r.dest_city),
      receiverName: String(r.receiver_name),
      codAmount: Number(r.cod_amount),
      deliveredAt: String(r.delivered_at),
    }));

    const totalPendingAmount = round2(
      pendingShipments.reduce((sum, item) => sum + item.codAmount, 0)
    );

    res.json({
      totalPendingAmount,
      pendingShipments,
    });
  });

  router.get('/cod/batches', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: riders cannot access COD batches' });
      return;
    }

    const whereClause = user.role === 'MERCHANT' ? 'WHERE cb.merchant_id = ?' : '';
    const params = user.role === 'MERCHANT' ? [user.sub] : [];

    const batches = db
      .queryAll(
        `SELECT
          cb.*,
          u.company_name AS merchant_company,
          adm.name AS approved_by_name
        FROM cod_batches cb
        INNER JOIN users u ON u.id = cb.merchant_id
        LEFT JOIN users adm ON adm.id = cb.approved_by
        ${whereClause}
        ORDER BY cb.created_at DESC, cb.id DESC`,
        params
      )
      .map((b) => ({
        id: Number(b.id),
        batchCode: String(b.batch_code),
        merchantId: Number(b.merchant_id),
        merchantCompany: String(b.merchant_company),
        totalCodAmount: Number(b.total_cod_amount),
        totalShipments: Number(b.total_shipments),
        status: String(b.status),
        approvedBy: b.approved_by !== null && b.approved_by !== undefined ? Number(b.approved_by) : null,
        approvedByName: b.approved_by_name ? String(b.approved_by_name) : null,
        createdAt: String(b.created_at),
        settledAt: b.settled_at ? String(b.settled_at) : null,
      }));

    res.json({ batches });
  });

  router.post('/cod/settle', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (user.role !== 'ADMIN') {
        res.status(403).json({ error: 'Forbidden: only Admin can settle COD remittance batches' });
        return;
      }

      const merchantId = Number(req.body?.merchantId);
      const rawAwbs: unknown[] = Array.isArray(req.body?.awbNumbers) ? req.body.awbNumbers : [];
      const awbNumbers: string[] = Array.from(
        new Set(
          rawAwbs
            .filter((a): a is string => typeof a === 'string')
            .map((a) => a.trim().toUpperCase())
            .filter((a) => a.length > 0)
        )
      );

      if (!Number.isInteger(merchantId) || merchantId <= 0 || awbNumbers.length === 0) {
        res.status(400).json({ error: 'Valid merchantId and non-empty awbNumbers array are required' });
        return;
      }

      const result = db.transaction(() => {
        const merchant = db.queryOne<{
          id: number;
          role: string;
          company_name: string;
          wallet_balance: number;
        }>('SELECT id, role, company_name, wallet_balance FROM users WHERE id = ?', [merchantId]);

        if (!merchant || merchant.role !== 'MERCHANT') {
          throw new HttpError(404, 'Target merchant not found');
        }

        const shipmentRows: Array<{ id: number; awb: string; codAmount: number }> = [];
        let totalCodAmount = 0;

        for (const awb of awbNumbers) {
          const s = db.queryOne<{
            id: number;
            awb_number: string;
            merchant_id: number;
            payment_mode: string;
            cod_amount: number;
            status: string;
            cod_settled: number;
          }>(
            `SELECT id, awb_number, merchant_id, payment_mode, cod_amount, status, cod_settled
             FROM shipments WHERE awb_number = ?`,
            [awb]
          );

          if (!s) {
            throw new HttpError(404, `Shipment ${awb} not found`);
          }
          if (Number(s.merchant_id) !== merchantId) {
            throw new HttpError(400, `Shipment ${awb} does not belong to merchant ID ${merchantId}`);
          }
          if (String(s.payment_mode) !== 'COD') {
            throw new HttpError(400, `Shipment ${awb} is not a COD order`);
          }
          if (String(s.status) !== 'DELIVERED') {
            throw new HttpError(
              409,
              `Shipment ${awb} is in status ${String(s.status)}; only DELIVERED COD shipments can be settled`
            );
          }
          if (Number(s.cod_settled) === 1) {
            throw new HttpError(409, `Shipment ${awb} is already settled in a COD batch`);
          }

          const amt = round2(Number(s.cod_amount));
          totalCodAmount = round2(totalCodAmount + amt);
          shipmentRows.push({ id: Number(s.id), awb: String(s.awb_number), codAmount: amt });
        }

        const batchCode = generateBatchCode(db);
        const batchInsert = db.run(
          `INSERT INTO cod_batches (
            batch_code, merchant_id, total_cod_amount, total_shipments, status, approved_by, settled_at
          ) VALUES (?, ?, ?, ?, 'SETTLED', ?, datetime('now'))`,
          [batchCode, merchantId, totalCodAmount, shipmentRows.length, user.sub]
        );
        const batchId = batchInsert.lastInsertRowid;

        for (const row of shipmentRows) {
          db.run(
            `UPDATE shipments
             SET cod_settled = 1, cod_batch_id = ?, updated_at = datetime('now')
             WHERE id = ?`,
            [batchId, row.id]
          );
        }

        const newBalance = round2(Number(merchant.wallet_balance) + totalCodAmount);
        db.run('UPDATE users SET wallet_balance = ? WHERE id = ?', [newBalance, merchantId]);

        db.run(
          `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes)
           VALUES (?, ?, 'COD_REMITTANCE', ?, ?, ?)`,
          [
            merchantId,
            shipmentRows.length === 1 ? shipmentRows[0].awb : null,
            totalCodAmount,
            newBalance,
            `COD remittance batch ${batchCode} (${shipmentRows.length} shipment${
              shipmentRows.length === 1 ? '' : 's'
            })`,
          ]
        );

        const batchRow = db.queryOne(
          `SELECT cb.*, u.company_name AS merchant_company, adm.name AS approved_by_name
           FROM cod_batches cb
           INNER JOIN users u ON u.id = cb.merchant_id
           LEFT JOIN users adm ON adm.id = cb.approved_by
           WHERE cb.id = ?`,
          [batchId]
        )!;

        return {
          batch: {
            id: Number(batchRow.id),
            batchCode: String(batchRow.batch_code),
            merchantId: Number(batchRow.merchant_id),
            merchantCompany: String(batchRow.merchant_company),
            totalCodAmount: Number(batchRow.total_cod_amount),
            totalShipments: Number(batchRow.total_shipments),
            status: String(batchRow.status),
            approvedBy: Number(batchRow.approved_by),
            approvedByName: String(batchRow.approved_by_name),
            createdAt: String(batchRow.created_at),
            settledAt: String(batchRow.settled_at),
          },
          walletBalance: newBalance,
          settledAwbs: shipmentRows.map((r) => r.awb),
        };
      });

      res.status(201).json(result);
    } catch (err) {
      if (err instanceof HttpError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  return router;
}
