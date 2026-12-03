import crypto from 'crypto';
import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth';
import { round2 } from '../services/rateEngine';
import { HttpError, syncSlaBreaches } from '../services/shipmentService';

const VALID_CLAIM_TYPES = new Set(['DAMAGED', 'LOST', 'SHORT_DELIVERY']);

function generateClaimCode(db: DatabaseClient): string {
  for (let i = 0; i < 15; i += 1) {
    const code = `CLM-2026-${crypto.randomInt(100000, 1000000)}`;
    const existing = db.queryOne('SELECT id FROM claims WHERE claim_code = ?', [code]);
    if (!existing) return code;
  }
  return `CLM-2026-${String(Date.now()).slice(-6)}`;
}

function formatClaimRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    claimCode: String(row.claim_code),
    shipmentId: Number(row.shipment_id),
    awbNumber: String(row.awb_number),
    merchantId: Number(row.merchant_id),
    merchantCompany: row.merchant_company ? String(row.merchant_company) : undefined,
    claimType: String(row.claim_type),
    claimAmount: Number(row.claim_amount),
    declaredValue: Number(row.declared_value),
    reason: String(row.reason),
    status: String(row.status),
    resolutionNotes: String(row.resolution_notes || ''),
    reviewedBy: row.reviewed_by !== null && row.reviewed_by !== undefined ? Number(row.reviewed_by) : null,
    reviewedByName: row.reviewed_by_name ? String(row.reviewed_by_name) : null,
    shipmentStatus: row.shipment_status ? String(row.shipment_status) : undefined,
    slaBreached: row.sla_breached !== undefined ? Number(row.sla_breached) === 1 : undefined,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function createClaimsRouter(db: DatabaseClient): Router {
  const router = Router();

  router.get('/claims', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: riders cannot access merchant claims' });
      return;
    }

    syncSlaBreaches(db);
    const whereClause = user.role === 'MERCHANT' ? 'WHERE c.merchant_id = ?' : '';
    const params = user.role === 'MERCHANT' ? [user.sub] : [];

    const rows = db.queryAll(
      `SELECT
        c.*,
        u.company_name AS merchant_company,
        s.status AS shipment_status,
        s.sla_breached AS sla_breached,
        adm.name AS reviewed_by_name
      FROM claims c
      INNER JOIN users u ON u.id = c.merchant_id
      INNER JOIN shipments s ON s.id = c.shipment_id
      LEFT JOIN users adm ON adm.id = c.reviewed_by
      ${whereClause}
      ORDER BY c.created_at DESC, c.id DESC`,
      params
    );

    res.json({
      claims: rows.map(formatClaimRow),
    });
  });

  router.post('/claims', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (user.role !== 'MERCHANT') {
        res.status(403).json({ error: 'Forbidden: only merchants can submit shipment claims' });
        return;
      }

      const awbNumber =
        typeof req.body?.awbNumber === 'string' ? req.body.awbNumber.trim().toUpperCase() : '';
      const claimType =
        typeof req.body?.claimType === 'string' ? req.body.claimType.trim().toUpperCase() : '';
      const claimAmount = Number(req.body?.claimAmount);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';

      if (!awbNumber || !VALID_CLAIM_TYPES.has(claimType) || !reason) {
        res.status(400).json({
          error: 'Valid awbNumber, claimType (DAMAGED, LOST, SHORT_DELIVERY), and reason are required',
        });
        return;
      }

      if (!Number.isFinite(claimAmount) || claimAmount <= 0) {
        res.status(400).json({ error: 'Claim amount must be greater than 0' });
        return;
      }

      const roundedClaimAmount = round2(claimAmount);

      const created = db.transaction(() => {
        const shipment = db.queryOne<{
          id: number;
          awb_number: string;
          merchant_id: number;
          declared_value: number;
        }>('SELECT id, awb_number, merchant_id, declared_value FROM shipments WHERE awb_number = ?', [
          awbNumber,
        ]);

        if (!shipment) {
          throw new HttpError(404, `Shipment ${awbNumber} not found`);
        }

        if (Number(shipment.merchant_id) !== user.sub) {
          throw new HttpError(403, 'Forbidden: cannot file claim for another merchant shipment');
        }

        const declaredValue = round2(Number(shipment.declared_value));
        if (roundedClaimAmount > declaredValue) {
          throw new HttpError(
            400,
            `Claim amount ₹${roundedClaimAmount.toFixed(2)} exceeds shipment declared value ₹${declaredValue.toFixed(2)}`
          );
        }

        const existingClaim = db.queryOne<{ id: number; status: string }>(
          `SELECT id, status FROM claims
           WHERE shipment_id = ? AND status IN ('OPEN', 'APPROVED')`,
          [Number(shipment.id)]
        );
        if (existingClaim) {
          throw new HttpError(
            409,
            `An ${existingClaim.status} claim already exists for shipment ${awbNumber}`
          );
        }

        const claimCode = generateClaimCode(db);
        const ins = db.run(
          `INSERT INTO claims (
            claim_code, shipment_id, awb_number, merchant_id, claim_type,
            claim_amount, declared_value, reason, status
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'OPEN')`,
          [
            claimCode,
            Number(shipment.id),
            awbNumber,
            user.sub,
            claimType,
            roundedClaimAmount,
            declaredValue,
            reason,
          ]
        );

        const row = db.queryOne(
          `SELECT c.*, u.company_name AS merchant_company, s.status AS shipment_status, s.sla_breached
           FROM claims c
           INNER JOIN users u ON u.id = c.merchant_id
           INNER JOIN shipments s ON s.id = c.shipment_id
           WHERE c.id = ?`,
          [ins.lastInsertRowid]
        )!;
        return formatClaimRow(row);
      });

      res.status(201).json({ claim: created });
    } catch (err) {
      if (err instanceof HttpError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.patch('/claims/:id/decision', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (user.role !== 'ADMIN') {
        res.status(403).json({ error: 'Forbidden: only Admin can approve or reject claims' });
        return;
      }

      const rawId = req.params.id;
      const claimId = Number(Array.isArray(rawId) ? rawId[0] : rawId);
      const decision =
        typeof req.body?.decision === 'string' ? req.body.decision.trim().toUpperCase() : '';
      const resolutionNotes =
        typeof req.body?.resolutionNotes === 'string' ? req.body.resolutionNotes.trim() : '';

      if (!Number.isInteger(claimId) || claimId <= 0) {
        res.status(400).json({ error: 'Invalid claim ID' });
        return;
      }

      if (decision !== 'APPROVED' && decision !== 'REJECTED') {
        res.status(400).json({ error: 'Decision must be APPROVED or REJECTED' });
        return;
      }

      const result = db.transaction(() => {
        const claim = db.queryOne<{
          id: number;
          claim_code: string;
          awb_number: string;
          merchant_id: number;
          claim_amount: number;
          status: string;
        }>('SELECT * FROM claims WHERE id = ?', [claimId]);

        if (!claim) {
          throw new HttpError(404, `Claim #${claimId} not found`);
        }

        if (String(claim.status) !== 'OPEN') {
          throw new HttpError(
            409,
            `Claim ${String(claim.claim_code)} is already ${String(claim.status)}`
          );
        }

        db.run(
          `UPDATE claims
           SET status = ?, resolution_notes = ?, reviewed_by = ?, updated_at = datetime('now')
           WHERE id = ?`,
          [decision, resolutionNotes, user.sub, claimId]
        );

        let walletBalance: number | undefined;
        if (decision === 'APPROVED') {
          const payout = round2(Number(claim.claim_amount));
          const merchant = db.queryOne<{ wallet_balance: number }>(
            'SELECT wallet_balance FROM users WHERE id = ?',
            [Number(claim.merchant_id)]
          );
          if (!merchant) {
            throw new HttpError(500, 'Merchant account missing');
          }

          walletBalance = round2(Number(merchant.wallet_balance) + payout);
          db.run('UPDATE users SET wallet_balance = ? WHERE id = ?', [
            walletBalance,
            Number(claim.merchant_id),
          ]);

          db.run(
            `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes)
             VALUES (?, ?, 'CLAIM_PAYOUT', ?, ?, ?)`,
            [
              Number(claim.merchant_id),
              String(claim.awb_number),
              payout,
              walletBalance,
              `Approved claim ${String(claim.claim_code)} payout for ${String(claim.awb_number)}`,
            ]
          );
        }

        const updated = db.queryOne(
          `SELECT c.*, u.company_name AS merchant_company, s.status AS shipment_status,
                  s.sla_breached, adm.name AS reviewed_by_name
           FROM claims c
           INNER JOIN users u ON u.id = c.merchant_id
           INNER JOIN shipments s ON s.id = c.shipment_id
           LEFT JOIN users adm ON adm.id = c.reviewed_by
           WHERE c.id = ?`,
          [claimId]
        )!;

        return {
          claim: formatClaimRow(updated),
          ...(walletBalance !== undefined ? { walletBalance } : {}),
        };
      });

      res.json(result);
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
