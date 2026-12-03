import crypto from 'crypto';
import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth';
import {
  computeRateBreakdown,
  PaymentMode,
  PincodeZoneRow,
  RateValidationError,
  round2,
} from '../services/rateEngine';
import { generateDeliveryOtp } from '../utils/crypto';

class HttpError extends Error {
  public readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function paramStr(val: string | string[] | undefined): string {
  return (Array.isArray(val) ? val[0] : val || '').trim();
}

function toPincodeZone(row: Record<string, unknown> | undefined): PincodeZoneRow | undefined {
  if (!row) return undefined;
  return {
    pincode: String(row.pincode),
    city: String(row.city),
    state: String(row.state),
    zone: String(row.zone) as PincodeZoneRow['zone'],
    serviceable: Number(row.serviceable),
    cod_allowed: Number(row.cod_allowed),
    sla_days: Number(row.sla_days),
  };
}

function formatShipmentRow(row: Record<string, unknown>) {
  return {
    id: Number(row.id),
    awbNumber: String(row.awb_number),
    merchantId: Number(row.merchant_id),
    merchantName: row.merchant_name ? String(row.merchant_name) : undefined,
    merchantCompany: row.merchant_company ? String(row.merchant_company) : undefined,
    merchantCity: row.merchant_city ? String(row.merchant_city) : undefined,
    riderId: row.rider_id !== null && row.rider_id !== undefined ? Number(row.rider_id) : null,
    originPincode: String(row.origin_pincode),
    originCity: row.origin_city ? String(row.origin_city) : undefined,
    destPincode: String(row.dest_pincode),
    destCity: row.dest_city ? String(row.dest_city) : undefined,
    zone: String(row.zone),
    receiverName: String(row.receiver_name),
    receiverPhone: String(row.receiver_phone),
    receiverAddress: String(row.receiver_address),
    paymentMode: String(row.payment_mode),
    codAmount: Number(row.cod_amount),
    declaredValue: Number(row.declared_value),
    actualWeightKg: Number(row.actual_weight_kg),
    lengthCm: Number(row.length_cm),
    widthCm: Number(row.width_cm),
    heightCm: Number(row.height_cm),
    volumetricWeightKg: Number(row.volumetric_weight_kg),
    chargeableWeightKg: Number(row.chargeable_weight_kg),
    baseFreight: Number(row.base_freight),
    fuelSurcharge: Number(row.fuel_surcharge),
    codFee: Number(row.cod_fee),
    gstAmount: Number(row.gst_amount),
    totalCharge: Number(row.total_charge),
    status: String(row.status),
    deliveryOtp: String(row.delivery_otp),
    ndrAttempts: Number(row.ndr_attempts),
    promisedDate: String(row.promised_date),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function generateUniqueAwb(db: DatabaseClient): string {
  for (let i = 0; i < 15; i += 1) {
    const suffix = String(crypto.randomInt(100000, 1000000));
    const candidate = `PTK2026${suffix}`;
    const existing = db.queryOne('SELECT id FROM shipments WHERE awb_number = ?', [candidate]);
    if (!existing) {
      return candidate;
    }
  }
  return `PTK2026${String(Date.now()).slice(-6)}`;
}

function computePromisedDate(slaDays: number): string {
  const target = new Date(Date.now() + slaDays * 86400 * 1000);
  return target.toISOString().slice(0, 10);
}

const SHIPMENT_SELECT = `
  SELECT
    s.*,
    u.name AS merchant_name,
    u.company_name AS merchant_company,
    u.city AS merchant_city,
    op.city AS origin_city,
    dp.city AS dest_city
  FROM shipments s
  INNER JOIN users u ON u.id = s.merchant_id
  INNER JOIN pincode_zones op ON op.pincode = s.origin_pincode
  INNER JOIN pincode_zones dp ON dp.pincode = s.dest_pincode
`;

export function createShipmentsRouter(db: DatabaseClient): Router {
  const router = Router();

  router.post('/shipments', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (user.role === 'RIDER') {
        res.status(403).json({ error: 'Riders are not permitted to book shipments' });
        return;
      }

      const merchantId =
        user.role === 'MERCHANT' ? user.sub : Number(req.body?.merchantId ?? 0);
      if (!Number.isInteger(merchantId) || merchantId <= 0) {
        res.status(400).json({ error: 'Valid merchantId is required when booking as Admin' });
        return;
      }

      const originPincode =
        typeof req.body?.originPincode === 'string' ? req.body.originPincode.trim() : '';
      const destPincode =
        typeof req.body?.destPincode === 'string' ? req.body.destPincode.trim() : '';
      const receiverName =
        typeof req.body?.receiverName === 'string' ? req.body.receiverName.trim() : '';
      const receiverPhone =
        typeof req.body?.receiverPhone === 'string' ? req.body.receiverPhone.trim() : '';
      const receiverAddress =
        typeof req.body?.receiverAddress === 'string' ? req.body.receiverAddress.trim() : '';

      if (!originPincode || !destPincode || !receiverName || !receiverPhone || !receiverAddress) {
        res.status(400).json({
          error:
            'Origin pincode, destination pincode, receiver name, receiver phone, and receiver address are required',
        });
        return;
      }

      if (!/^[6-9]\d{9}$/.test(receiverPhone.replace(/[\s+-]/g, '').slice(-10))) {
        res.status(400).json({ error: 'Receiver phone must be a valid 10-digit Indian mobile number' });
        return;
      }

      const originZone = toPincodeZone(
        db.queryOne('SELECT * FROM pincode_zones WHERE pincode = ?', [originPincode])
      );
      const destZone = toPincodeZone(
        db.queryOne('SELECT * FROM pincode_zones WHERE pincode = ?', [destPincode])
      );

      const paymentMode = (
        typeof req.body?.paymentMode === 'string' ? req.body.paymentMode.trim().toUpperCase() : ''
      ) as PaymentMode;

      const codAmount =
        paymentMode === 'COD' ? Number(req.body?.codAmount) : Number(req.body?.codAmount ?? 0);
      const declaredValue = Number(req.body?.declaredValue ?? (paymentMode === 'COD' ? codAmount : 1000));
      if (!Number.isFinite(declaredValue) || declaredValue <= 0) {
        res.status(400).json({ error: 'Declared value must be greater than 0' });
        return;
      }

      const breakdown = computeRateBreakdown(
        {
          originPincode,
          destPincode,
          actualWeightKg: Number(req.body?.actualWeightKg),
          lengthCm: Number(req.body?.lengthCm),
          widthCm: Number(req.body?.widthCm),
          heightCm: Number(req.body?.heightCm),
          paymentMode,
          codAmount,
        },
        originZone,
        destZone
      );

      const result = db.transaction(() => {
        const merchant = db.queryOne<{
          id: number;
          name: string;
          company_name: string;
          role: string;
          wallet_balance: number;
        }>('SELECT id, name, company_name, role, wallet_balance FROM users WHERE id = ?', [
          merchantId,
        ]);

        if (!merchant || merchant.role !== 'MERCHANT') {
          throw new HttpError(400, 'Target merchant account not found');
        }

        const currentBalance = round2(Number(merchant.wallet_balance));
        if (currentBalance < breakdown.totalCharge) {
          throw new HttpError(
            400,
            `Insufficient wallet balance. Required ₹${breakdown.totalCharge.toFixed(2)}, Available ₹${currentBalance.toFixed(2)}`
          );
        }

        const newBalance = round2(currentBalance - breakdown.totalCharge);
        const awbNumber = generateUniqueAwb(db);
        const deliveryOtp = generateDeliveryOtp();
        const promisedDate = computePromisedDate(breakdown.slaDays);

        db.run('UPDATE users SET wallet_balance = ? WHERE id = ?', [newBalance, merchantId]);

        const insertRes = db.run(
          `INSERT INTO shipments (
            awb_number, merchant_id, rider_id, origin_pincode, dest_pincode, zone,
            receiver_name, receiver_phone, receiver_address, payment_mode, cod_amount,
            declared_value, actual_weight_kg, length_cm, width_cm, height_cm,
            volumetric_weight_kg, chargeable_weight_kg, base_freight, fuel_surcharge,
            cod_fee, gst_amount, total_charge, status, delivery_otp, ndr_attempts,
            promised_date
          ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BOOKED', ?, 0, ?)`,
          [
            awbNumber,
            merchantId,
            originPincode,
            destPincode,
            breakdown.zone,
            receiverName,
            receiverPhone,
            receiverAddress,
            breakdown.paymentMode,
            breakdown.codAmount,
            round2(declaredValue),
            breakdown.actualWeightKg,
            Number(req.body.lengthCm),
            Number(req.body.widthCm),
            Number(req.body.heightCm),
            breakdown.volumetricWeightKg,
            breakdown.chargeableWeightKg,
            breakdown.baseFreight,
            breakdown.fuelSurcharge,
            breakdown.codFee,
            breakdown.gstAmount,
            breakdown.totalCharge,
            deliveryOtp,
            promisedDate,
          ]
        );

        const shipmentId = insertRes.lastInsertRowid;

        db.run(
          `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes)
           VALUES (?, ?, 'SHIPMENT_DEBIT', ?, ?, ?)`,
          [
            merchantId,
            awbNumber,
            -breakdown.totalCharge,
            newBalance,
            `Freight charge for ${awbNumber} (${breakdown.originCity} -> ${breakdown.destCity})`,
          ]
        );

        const actorName = String(merchant.company_name || merchant.name);
        db.run(
          `INSERT INTO tracking_events (shipment_id, status, location, remarks, actor_name)
           VALUES (?, 'BOOKED', ?, ?, ?)`,
          [
            shipmentId,
            `${breakdown.originCity} Hub (${originPincode})`,
            `Shipment booked (${breakdown.paymentMode}${
              breakdown.paymentMode === 'COD' ? ` ₹${breakdown.codAmount.toFixed(2)}` : ''
            })`,
            actorName,
          ]
        );

        const created = db.queryOne(`${SHIPMENT_SELECT} WHERE s.id = ?`, [shipmentId])!;
        return {
          shipment: formatShipmentRow(created),
          rateBreakdown: breakdown,
          walletBalance: newBalance,
        };
      });

      res.status(201).json(result);
    } catch (err) {
      if (err instanceof RateValidationError || err instanceof HttpError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.get('/shipments', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: riders cannot list all merchant shipments' });
      return;
    }

    const conditions: string[] = [];
    const params: (string | number)[] = [];

    if (user.role === 'MERCHANT') {
      conditions.push('s.merchant_id = ?');
      params.push(user.sub);
    }

    if (typeof req.query.status === 'string' && req.query.status.trim()) {
      conditions.push('s.status = ?');
      params.push(req.query.status.trim().toUpperCase());
    }

    if (typeof req.query.search === 'string' && req.query.search.trim()) {
      const term = `%${req.query.search.trim()}%`;
      conditions.push('(s.awb_number LIKE ? OR s.receiver_name LIKE ? OR s.dest_pincode LIKE ?)');
      params.push(term, term, term);
    }

    const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db.queryAll(`${SHIPMENT_SELECT} ${whereSql} ORDER BY s.created_at DESC, s.id DESC`, params);

    res.json({
      shipments: rows.map(formatShipmentRow),
    });
  });

  router.get('/shipments/:awb', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: insufficient permissions' });
      return;
    }

    const awb = paramStr(req.params.awb).toUpperCase();
    const row = db.queryOne(`${SHIPMENT_SELECT} WHERE s.awb_number = ?`, [awb]);
    if (!row) {
      res.status(404).json({ error: `Shipment ${awb} not found` });
      return;
    }

    if (user.role === 'MERCHANT' && Number(row.merchant_id) !== user.sub) {
      res.status(403).json({ error: 'Forbidden: cannot access another merchant shipment' });
      return;
    }

    const events = db
      .queryAll(
        `SELECT id, status, location, remarks, actor_name, created_at
         FROM tracking_events
         WHERE shipment_id = ?
         ORDER BY created_at ASC, id ASC`,
        [Number(row.id)]
      )
      .map((e) => ({
        id: Number(e.id),
        status: String(e.status),
        location: String(e.location),
        remarks: String(e.remarks),
        actorName: String(e.actor_name),
        createdAt: String(e.created_at),
      }));

    res.json({
      shipment: formatShipmentRow(row),
      events,
    });
  });

  router.get('/shipments/:awb/label', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).send('Forbidden');
      return;
    }

    const awb = paramStr(req.params.awb).toUpperCase();
    const row = db.queryOne(`${SHIPMENT_SELECT} WHERE s.awb_number = ?`, [awb]);
    if (!row) {
      res.status(404).send('Shipment not found');
      return;
    }

    if (user.role === 'MERCHANT' && Number(row.merchant_id) !== user.sub) {
      res.status(403).send('Forbidden: cannot access another merchant AWB label');
      return;
    }

    const s = formatShipmentRow(row);
    const bars = Array.from(s.awbNumber)
      .map((ch, idx) => {
        const w = ((ch.charCodeAt(0) + idx) % 3) + 1;
        return `<span style="display:inline-block;height:46px;width:${w * 2}px;background:#111827;margin-right:2px;"></span>`;
      })
      .join('');

    const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>AWB Label - ${escapeHtml(s.awbNumber)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@600;700&family=Plus+Jakarta+Sans:wght@500;600;700;800&display=swap" rel="stylesheet" />
  <style>
    body { font-family: "Plus Jakarta Sans", Arial, sans-serif; background: #F8FAFC; color: #0F172A; margin: 28px; }
    .toolbar { max-width: 580px; margin: 0 auto 14px; display: flex; justify-content: space-between; align-items: center; }
    .back-link { color: #475569; text-decoration: none; font-size: 13.5px; font-weight: 600; }
    .back-link:hover { color: #0F172A; }
    .btn { background: linear-gradient(135deg, #EA580C 0%, #DC2626 100%); color: #FFFFFF; border: none; padding: 9px 18px; font-weight: 700; font-size: 13px; border-radius: 8px; cursor: pointer; font-family: inherit; box-shadow: 0 4px 10px rgba(234,88,12,0.25); }
    .label-box { max-width: 580px; margin: 0 auto; background: #FFFFFF; border: 2px solid #0F172A; border-radius: 12px; padding: 20px; box-shadow: 0 12px 28px -8px rgba(15,23,42,0.12); }
    .row { display: flex; justify-content: space-between; border-bottom: 1px solid #CBD5E1; padding: 12px 0; gap: 14px; }
    .row:last-child { border-bottom: none; }
    .brand { font-size: 18px; font-weight: 800; letter-spacing: -0.02em; display: flex; align-items: center; gap: 8px; }
    .brand-badge { display: inline-flex; width: 26px; height: 26px; align-items: center; justify-content: center; border-radius: 6px; background: #EA580C; color: #FFFFFF; font-family: "JetBrains Mono", monospace; font-size: 12px; }
    .zone-pill { border: 1.5px solid #0F172A; border-radius: 999px; padding: 4px 12px; font-weight: 700; font-size: 12px; font-family: "JetBrains Mono", monospace; }
    .awb { font-family: "JetBrains Mono", Consolas, monospace; font-size: 21px; font-weight: 700; letter-spacing: 1.5px; margin-top: 8px; }
    .muted { color: #64748B; font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; margin-bottom: 4px; }
    .strong { font-weight: 700; font-size: 14px; }
    .mono { font-family: "JetBrains Mono", monospace; }
    .cod-banner { background: #FFF7ED; border: 1.5px solid #EA580C; border-radius: 8px; padding: 10px 14px; font-weight: 800; color: #C2410C; text-align: center; letter-spacing: 0.02em; }
    .prepaid-banner { background: #F0FDF4; border: 1.5px solid #15803D; border-radius: 8px; padding: 10px 14px; font-weight: 800; color: #15803D; text-align: center; letter-spacing: 0.02em; }
    @media print { .toolbar { display: none; } body { background: #FFFFFF; margin: 0; } .label-box { box-shadow: none; border-radius: 0; } }
  </style>
</head>
<body>
  <div class="toolbar">
    <a class="back-link" href="/dashboard">&larr; Back to Dashboard</a>
    <button class="btn" data-testid="print-label-btn" onclick="window.print()">Print Shipping Label</button>
  </div>
  <div class="label-box" data-testid="awb-label-sheet">
    <div class="row" style="align-items:center;">
      <div>
        <div class="brand"><span class="brand-badge">PT</span>PARCELTRACK OMS</div>
        <div style="font-size:12px;color:#64748B;margin-top:2px;">Surface &amp; Air Express Logistics</div>
      </div>
      <div class="zone-pill">${escapeHtml(s.zone)} | SLA ${escapeHtml(s.promisedDate)}</div>
    </div>
    <div class="row" style="flex-direction:column;align-items:center;">
      <div>${bars}${bars}</div>
      <div class="awb" data-testid="label-awb">${escapeHtml(s.awbNumber)}</div>
    </div>
    <div class="row">
      <div style="flex:1;">
        <div class="muted">Ship To (Consignee)</div>
        <div class="strong">${escapeHtml(s.receiverName)}</div>
        <div style="font-size:13px;margin-top:4px;">${escapeHtml(s.receiverAddress)}</div>
        <div style="font-size:13px;margin-top:4px;"><strong class="mono">PIN: ${escapeHtml(s.destPincode)}</strong> (${escapeHtml(s.destCity || '')})</div>
        <div style="font-size:13px;margin-top:2px;">Phone: <span class="mono">${escapeHtml(s.receiverPhone)}</span></div>
      </div>
      <div style="width:190px;border-left:1px solid #CBD5E1;padding-left:14px;">
        <div class="muted">Shipper</div>
        <div class="strong">${escapeHtml(s.merchantCompany || s.merchantName || '')}</div>
        <div style="font-size:13px;margin-top:4px;">Origin: ${escapeHtml(s.originCity || '')} (<span class="mono">${escapeHtml(s.originPincode)}</span>)</div>
      </div>
    </div>
    <div class="row">
      <div>
        <div class="muted">Chargeable Weight</div>
        <div class="strong mono">${s.chargeableWeightKg.toFixed(2)} kg <span style="font-weight:500;color:#64748B;">(Act: ${s.actualWeightKg.toFixed(2)} kg)</span></div>
      </div>
      <div>
        <div class="muted">Dimensions (cm)</div>
        <div class="strong mono">${s.lengthCm} x ${s.widthCm} x ${s.heightCm}</div>
      </div>
      <div>
        <div class="muted">Total Freight</div>
        <div class="strong mono">&#8377;${s.totalCharge.toFixed(2)}</div>
      </div>
    </div>
    <div style="padding-top:12px;">
      ${
        s.paymentMode === 'COD'
          ? `<div class="cod-banner">CASH ON DELIVERY &mdash; COLLECT &#8377;${s.codAmount.toFixed(2)}</div>`
          : `<div class="prepaid-banner">PREPAID SHIPMENT &mdash; DO NOT COLLECT CASH</div>`
      }
    </div>
  </div>
</body>
</html>`;

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  });

  router.post('/shipments/:awb/cancel', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (user.role === 'RIDER') {
        res.status(403).json({ error: 'Forbidden: riders cannot cancel shipments' });
        return;
      }

      const awb = paramStr(req.params.awb).toUpperCase();

      const result = db.transaction(() => {
        const shipment = db.queryOne(`${SHIPMENT_SELECT} WHERE s.awb_number = ?`, [awb]);
        if (!shipment) {
          throw new HttpError(404, `Shipment ${awb} not found`);
        }

        if (user.role === 'MERCHANT' && Number(shipment.merchant_id) !== user.sub) {
          throw new HttpError(403, 'Forbidden: cannot cancel another merchant shipment');
        }

        const currentStatus = String(shipment.status);
        if (currentStatus !== 'BOOKED') {
          throw new HttpError(
            409,
            `Cannot cancel shipment in status ${currentStatus}. Cancellation is only allowed before pickup (BOOKED).`
          );
        }

        const merchantId = Number(shipment.merchant_id);
        const refundAmount = round2(Number(shipment.total_charge));

        const merchant = db.queryOne<{ wallet_balance: number }>(
          'SELECT wallet_balance FROM users WHERE id = ?',
          [merchantId]
        );
        if (!merchant) {
          throw new HttpError(500, 'Merchant account missing');
        }

        const newBalance = round2(Number(merchant.wallet_balance) + refundAmount);

        db.run(
          `UPDATE shipments
           SET status = 'CANCELLED', updated_at = datetime('now')
           WHERE id = ?`,
          [Number(shipment.id)]
        );

        db.run('UPDATE users SET wallet_balance = ? WHERE id = ?', [newBalance, merchantId]);

        db.run(
          `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes)
           VALUES (?, ?, 'CANCEL_REFUND', ?, ?, ?)`,
          [
            merchantId,
            awb,
            refundAmount,
            newBalance,
            `Pre-pickup cancellation refund for ${awb}`,
          ]
        );

        db.run(
          `INSERT INTO tracking_events (shipment_id, status, location, remarks, actor_name)
           VALUES (?, 'CANCELLED', ?, ?, ?)`,
          [
            Number(shipment.id),
            `${String(shipment.origin_city)} Hub (${String(shipment.origin_pincode)})`,
            'Shipment cancelled prior to pickup; full freight refunded to wallet',
            user.companyName || user.name,
          ]
        );

        const updated = db.queryOne(`${SHIPMENT_SELECT} WHERE s.id = ?`, [Number(shipment.id)])!;
        return {
          shipment: formatShipmentRow(updated),
          refundedAmount: refundAmount,
          walletBalance: newBalance,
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
