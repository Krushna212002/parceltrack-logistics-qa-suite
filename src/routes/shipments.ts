import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { AuthenticatedRequest, requireAuth } from '../middleware/auth';
import { PaymentMode, RateValidationError, round2 } from '../services/rateEngine';
import {
  bookSingleShipment,
  formatShipmentRow,
  HttpError,
  SHIPMENT_SELECT,
  syncSlaBreaches,
} from '../services/shipmentService';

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

function csvEscape(value: string | number | null | undefined): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

const REQUIRED_CSV_HEADERS = [
  'origin_pincode',
  'dest_pincode',
  'receiver_name',
  'receiver_phone',
  'receiver_address',
  'payment_mode',
  'cod_amount',
  'declared_value',
  'actual_weight_kg',
  'length_cm',
  'width_cm',
  'height_cm',
];

function parseCsvLine(line: string): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function extractCsvText(reqBody: unknown): string {
  if (typeof reqBody === 'string') return reqBody;
  if (reqBody && typeof reqBody === 'object' && !Buffer.isBuffer(reqBody)) {
    const obj = reqBody as Record<string, unknown>;
    if (typeof obj.csvContent === 'string') return obj.csvContent;
  }
  if (Buffer.isBuffer(reqBody)) {
    const raw = reqBody.toString('utf8');
    // Extract file content inside multipart boundary if present
    const headerEnd = raw.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const afterHeader = raw.slice(headerEnd + 4);
      const nextBoundary = afterHeader.indexOf('\r\n--');
      return (nextBoundary !== -1 ? afterHeader.slice(0, nextBoundary) : afterHeader).trim();
    }
    return raw;
  }
  return '';
}

const SCAN_CHAIN = [
  'BOOKED',
  'PICKED_UP',
  'ORIGIN_HUB',
  'IN_TRANSIT',
  'DEST_HUB',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
] as const;

const VALID_NDR_REASONS = new Set([
  'CUSTOMER_UNAVAILABLE',
  'WRONG_ADDRESS',
  'REFUSED_DELIVERY',
  'COD_NOT_READY',
]);

export function createShipmentsRouter(db: DatabaseClient): Router {
  const router = Router();

  router.post('/shipments/bulk-csv', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role !== 'MERCHANT') {
      res.status(403).json({ error: 'Forbidden: only merchants can upload bulk shipment manifests' });
      return;
    }

    const csvText = extractCsvText(req.body).replace(/^\uFEFF/, '').trim();
    if (!csvText) {
      res.status(400).json({ error: 'CSV content is empty' });
      return;
    }

    const rawLines = csvText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    if (rawLines.length < 2) {
      res.status(400).json({ error: 'CSV must contain a header row and at least one data row' });
      return;
    }

    const headers = parseCsvLine(rawLines[0]).map((h) => h.toLowerCase());
    const missingHeaders = REQUIRED_CSV_HEADERS.filter((reqH) => !headers.includes(reqH));
    if (missingHeaders.length > 0) {
      res.status(400).json({
        error: `Malformed CSV headers. Missing: ${missingHeaders.join(', ')}`,
      });
      return;
    }

    const dataLines = rawLines.slice(1);
    if (dataLines.length > 100) {
      res.status(400).json({ error: 'Bulk CSV upload supports a maximum of 100 rows per batch' });
      return;
    }

    const headerIdx = new Map<string, number>();
    headers.forEach((h, idx) => headerIdx.set(h, idx));

    const bookedAwbs: string[] = [];
    const errors: Array<{
      rowNumber: number;
      destPincode: string;
      receiverName: string;
      errorReason: string;
    }> = [];
    const errorCsvRows: string[] = [];

    dataLines.forEach((line, idx) => {
      const rowNumber = idx + 2;
      const cells = parseCsvLine(line);
      if (cells.length !== headers.length) {
        const msg = `Malformed CSV row (expected ${headers.length} columns, found ${cells.length})`;
        errors.push({ rowNumber, destPincode: '', receiverName: '', errorReason: msg });
        errorCsvRows.push([...cells, csvEscape(msg)].join(','));
        return;
      }

      const getVal = (col: string) => cells[headerIdx.get(col)!] ?? '';
      const originPincode = getVal('origin_pincode');
      const destPincode = getVal('dest_pincode');
      const receiverName = getVal('receiver_name');
      const receiverPhone = getVal('receiver_phone');
      const receiverAddress = getVal('receiver_address');
      const paymentMode = getVal('payment_mode').toUpperCase() as PaymentMode;
      const codAmount = paymentMode === 'COD' ? Number(getVal('cod_amount')) : Number(getVal('cod_amount') || 0);
      const declaredValue = Number(getVal('declared_value'));
      const actualWeightKg = Number(getVal('actual_weight_kg'));
      const lengthCm = Number(getVal('length_cm'));
      const widthCm = Number(getVal('width_cm'));
      const heightCm = Number(getVal('height_cm'));

      try {
        const booked = bookSingleShipment(db, user.sub, {
          originPincode,
          destPincode,
          receiverName,
          receiverPhone,
          receiverAddress,
          paymentMode,
          codAmount,
          declaredValue,
          actualWeightKg,
          lengthCm,
          widthCm,
          heightCm,
        });
        bookedAwbs.push(booked.shipment.awbNumber);
      } catch (err) {
        const reason =
          err instanceof RateValidationError || err instanceof HttpError
            ? err.message
            : 'Invalid row data';
        errors.push({
          rowNumber,
          destPincode,
          receiverName,
          errorReason: reason,
        });
        errorCsvRows.push([...cells.map((c) => csvEscape(c)), csvEscape(reason)].join(','));
      }
    });

    const errorCsv =
      errors.length > 0
        ? [`${headers.join(',')},error_reason`, ...errorCsvRows].join('\n')
        : '';

    res.json({
      totalRows: dataLines.length,
      bookedCount: bookedAwbs.length,
      failedCount: errors.length,
      bookedAwbs,
      errors,
      errorCsv,
    });
  });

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

      const paymentMode = (
        typeof req.body?.paymentMode === 'string' ? req.body.paymentMode.trim().toUpperCase() : ''
      ) as PaymentMode;

      const codAmount =
        paymentMode === 'COD' ? Number(req.body?.codAmount) : Number(req.body?.codAmount ?? 0);
      const declaredValue = Number(
        req.body?.declaredValue ?? (paymentMode === 'COD' ? codAmount : 1000)
      );

      const result = bookSingleShipment(db, merchantId, {
        originPincode: typeof req.body?.originPincode === 'string' ? req.body.originPincode : '',
        destPincode: typeof req.body?.destPincode === 'string' ? req.body.destPincode : '',
        receiverName: typeof req.body?.receiverName === 'string' ? req.body.receiverName : '',
        receiverPhone: typeof req.body?.receiverPhone === 'string' ? req.body.receiverPhone : '',
        receiverAddress:
          typeof req.body?.receiverAddress === 'string' ? req.body.receiverAddress : '',
        paymentMode,
        codAmount,
        declaredValue,
        actualWeightKg: Number(req.body?.actualWeightKg),
        lengthCm: Number(req.body?.lengthCm),
        widthCm: Number(req.body?.widthCm),
        heightCm: Number(req.body?.heightCm),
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

  router.get('/rider/shipments', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role !== 'RIDER' && user.role !== 'ADMIN') {
      res.status(403).json({ error: 'Forbidden: rider console access only' });
      return;
    }

    syncSlaBreaches(db);
    const rows =
      user.role === 'ADMIN'
        ? db.queryAll(`${SHIPMENT_SELECT} ORDER BY s.updated_at DESC, s.id DESC`)
        : db.queryAll(
            `${SHIPMENT_SELECT}
             WHERE (s.rider_id = ? OR (s.rider_id IS NULL AND s.status NOT IN ('DELIVERED', 'CANCELLED', 'RTO_DELIVERED')))
             ORDER BY s.updated_at DESC, s.id DESC`,
            [user.sub]
          );

    res.json({
      shipments: rows.map((r) => {
        const isAssignedOrAdmin = user.role === 'ADMIN' || Number(r.rider_id) === user.sub;
        return formatShipmentRow(r, isAssignedOrAdmin);
      }),
    });
  });

  router.get('/shipments', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: riders cannot list all merchant shipments' });
      return;
    }

    syncSlaBreaches(db);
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
    const rows = db.queryAll(
      `${SHIPMENT_SELECT} ${whereSql} ORDER BY s.created_at DESC, s.id DESC`,
      params
    );

    res.json({
      shipments: rows.map((r) => formatShipmentRow(r, true)),
    });
  });

  router.get('/shipments/:awb', requireAuth, (req: AuthenticatedRequest, res) => {
    const user = req.user!;
    if (user.role === 'RIDER') {
      res.status(403).json({ error: 'Forbidden: insufficient permissions' });
      return;
    }

    syncSlaBreaches(db);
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
      shipment: formatShipmentRow(row, true),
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

    const s = formatShipmentRow(row, true);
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
          [merchantId, awb, refundAmount, newBalance, `Pre-pickup cancellation refund for ${awb}`]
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
          shipment: formatShipmentRow(updated, true),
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

  // Strict 7-step hub scanning & OTP delivery
  router.post('/shipments/:awb/scan', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (user.role !== 'ADMIN' && user.role !== 'RIDER') {
        res.status(403).json({ error: 'Forbidden: only Admin or Field Rider can scan shipments' });
        return;
      }

      const awb = paramStr(req.params.awb).toUpperCase();
      const requestedStatus =
        typeof req.body?.nextStatus === 'string'
          ? req.body.nextStatus.trim().toUpperCase()
          : typeof req.body?.status === 'string'
            ? req.body.status.trim().toUpperCase()
            : '';

      const result = db.transaction(() => {
        const shipment = db.queryOne(`${SHIPMENT_SELECT} WHERE s.awb_number = ?`, [awb]);
        if (!shipment) {
          throw new HttpError(404, `Shipment ${awb} not found`);
        }

        const currentStatus = String(shipment.status);
        const currentIdx = SCAN_CHAIN.indexOf(currentStatus as (typeof SCAN_CHAIN)[number]);
        if (currentIdx === -1 || currentIdx >= SCAN_CHAIN.length - 1) {
          throw new HttpError(
            409,
            `Cannot scan shipment ${awb} from terminal/non-forward status ${currentStatus}`
          );
        }

        const expectedNext = SCAN_CHAIN[currentIdx + 1];
        if (requestedStatus && requestedStatus !== expectedNext) {
          throw new HttpError(
            409,
            `Invalid status transition ${currentStatus} -> ${requestedStatus}. Next valid step is ${expectedNext}.`
          );
        }

        if (expectedNext === 'DELIVERED') {
          const providedOtp =
            typeof req.body?.otp === 'string'
              ? req.body.otp.trim()
              : req.body?.otp !== undefined
                ? String(req.body.otp).trim()
                : '';
          if (!providedOtp || providedOtp !== String(shipment.delivery_otp)) {
            throw new HttpError(400, 'Invalid delivery OTP');
          }
        }

        const nextRiderId =
          user.role === 'RIDER'
            ? user.sub
            : req.body?.riderId
              ? Number(req.body.riderId)
              : shipment.rider_id !== null && shipment.rider_id !== undefined
                ? Number(shipment.rider_id)
                : null;

        db.run(
          `UPDATE shipments
           SET status = ?, rider_id = ?, updated_at = datetime('now')
           WHERE id = ?`,
          [expectedNext, nextRiderId, Number(shipment.id)]
        );

        const defaultLoc =
          expectedNext === 'PICKED_UP' || expectedNext === 'ORIGIN_HUB'
            ? `${String(shipment.origin_city)} Hub (${String(shipment.origin_pincode)})`
            : expectedNext === 'IN_TRANSIT'
              ? `${user.hubName || user.city} Linehaul`
              : `${String(shipment.dest_city)} Hub (${String(shipment.dest_pincode)})`;

        const location =
          typeof req.body?.location === 'string' && req.body.location.trim()
            ? req.body.location.trim()
            : defaultLoc;

        const defaultRemarks =
          expectedNext === 'DELIVERED'
            ? 'Delivered to consignee with 4-digit OTP verification'
            : `Scanned at ${expectedNext} stage`;

        const remarks =
          typeof req.body?.remarks === 'string' && req.body.remarks.trim()
            ? req.body.remarks.trim()
            : defaultRemarks;

        db.run(
          `INSERT INTO tracking_events (shipment_id, status, location, remarks, actor_name)
           VALUES (?, ?, ?, ?, ?)`,
          [Number(shipment.id), expectedNext, location, remarks, user.name]
        );

        const updated = db.queryOne(`${SHIPMENT_SELECT} WHERE s.id = ?`, [Number(shipment.id)])!;
        return {
          shipment: formatShipmentRow(updated, true),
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

  // NDR & 3-Attempt Auto-RTO
  router.post('/shipments/:awb/ndr', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (user.role !== 'ADMIN' && user.role !== 'RIDER') {
        res.status(403).json({ error: 'Forbidden: only Rider or Admin can record NDR attempts' });
        return;
      }

      const awb = paramStr(req.params.awb).toUpperCase();
      const reason =
        typeof req.body?.reason === 'string' ? req.body.reason.trim().toUpperCase() : '';
      if (!VALID_NDR_REASONS.has(reason)) {
        res.status(400).json({
          error:
            'Valid NDR reason is required: CUSTOMER_UNAVAILABLE, WRONG_ADDRESS, REFUSED_DELIVERY, or COD_NOT_READY',
        });
        return;
      }

      const result = db.transaction(() => {
        const shipment = db.queryOne(`${SHIPMENT_SELECT} WHERE s.awb_number = ?`, [awb]);
        if (!shipment) {
          throw new HttpError(404, `Shipment ${awb} not found`);
        }

        if (String(shipment.status) !== 'OUT_FOR_DELIVERY') {
          throw new HttpError(
            409,
            `NDR can only be marked when shipment is OUT_FOR_DELIVERY (current: ${String(shipment.status)})`
          );
        }

        const nextAttempts = Number(shipment.ndr_attempts) + 1;
        const location =
          typeof req.body?.location === 'string' && req.body.location.trim()
            ? req.body.location.trim()
            : `${String(shipment.dest_city)} (${String(shipment.dest_pincode)})`;
        const extraNotes =
          typeof req.body?.remarks === 'string' && req.body.remarks.trim()
            ? ` — ${req.body.remarks.trim()}`
            : '';

        const riderId =
          user.role === 'RIDER'
            ? user.sub
            : shipment.rider_id !== null && shipment.rider_id !== undefined
              ? Number(shipment.rider_id)
              : null;

        if (nextAttempts < 3) {
          db.run(
            `UPDATE shipments
             SET ndr_attempts = ?, ndr_reason = ?, rider_id = ?, updated_at = datetime('now')
             WHERE id = ?`,
            [nextAttempts, reason, riderId, Number(shipment.id)]
          );

          db.run(
            `INSERT INTO tracking_events (shipment_id, status, location, remarks, actor_name)
             VALUES (?, 'NDR', ?, ?, ?)`,
            [
              Number(shipment.id),
              location,
              `NDR Attempt ${nextAttempts}/3: ${reason}${extraNotes}`,
              user.name,
            ]
          );

          const updated = db.queryOne(`${SHIPMENT_SELECT} WHERE s.id = ?`, [Number(shipment.id)])!;
          return {
            shipment: formatShipmentRow(updated, true),
            rtoTriggered: false,
            rtoCharge: 0,
          };
        }

        // Attempt 3 -> Auto-RTO + debit 50% of base_freight from merchant wallet
        const rtoCharge = round2(Number(shipment.base_freight) * 0.5);
        const merchantId = Number(shipment.merchant_id);
        const merchant = db.queryOne<{ wallet_balance: number }>(
          'SELECT wallet_balance FROM users WHERE id = ?',
          [merchantId]
        );
        if (!merchant) {
          throw new HttpError(500, 'Merchant account missing');
        }

        const newBalance = round2(Number(merchant.wallet_balance) - rtoCharge);
        db.run('UPDATE users SET wallet_balance = ? WHERE id = ?', [newBalance, merchantId]);

        db.run(
          `UPDATE shipments
           SET status = 'RTO_INITIATED', ndr_attempts = ?, ndr_reason = ?, rto_charge = ?, rider_id = ?, updated_at = datetime('now')
           WHERE id = ?`,
          [nextAttempts, reason, rtoCharge, riderId, Number(shipment.id)]
        );

        db.run(
          `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes)
           VALUES (?, ?, 'RTO_DEBIT', ?, ?, ?)`,
          [
            merchantId,
            awb,
            -rtoCharge,
            newBalance,
            `Auto-RTO charge (50% base freight) after 3 NDR attempts for ${awb}`,
          ]
        );

        db.run(
          `INSERT INTO tracking_events (shipment_id, status, location, remarks, actor_name)
           VALUES (?, 'RTO_INITIATED', ?, ?, ?)`,
          [
            Number(shipment.id),
            location,
            `NDR Attempt 3/3 (${reason})${extraNotes}. Auto-RTO initiated; RTO fee ₹${rtoCharge.toFixed(2)} debited.`,
            user.name,
          ]
        );

        const updated = db.queryOne(`${SHIPMENT_SELECT} WHERE s.id = ?`, [Number(shipment.id)])!;
        return {
          shipment: formatShipmentRow(updated, true),
          rtoTriggered: true,
          rtoCharge,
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

  router.post('/shipments/:awb/rto-complete', requireAuth, (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      if (user.role !== 'ADMIN' && user.role !== 'RIDER') {
        res.status(403).json({ error: 'Forbidden: only Rider or Admin can complete RTO' });
        return;
      }

      const awb = paramStr(req.params.awb).toUpperCase();

      const result = db.transaction(() => {
        const shipment = db.queryOne(`${SHIPMENT_SELECT} WHERE s.awb_number = ?`, [awb]);
        if (!shipment) {
          throw new HttpError(404, `Shipment ${awb} not found`);
        }

        if (String(shipment.status) !== 'RTO_INITIATED') {
          throw new HttpError(
            409,
            `Cannot complete RTO from status ${String(shipment.status)}. Expected RTO_INITIATED.`
          );
        }

        db.run(
          `UPDATE shipments
           SET status = 'RTO_DELIVERED', updated_at = datetime('now')
           WHERE id = ?`,
          [Number(shipment.id)]
        );

        db.run(
          `INSERT INTO tracking_events (shipment_id, status, location, remarks, actor_name)
           VALUES (?, 'RTO_DELIVERED', ?, ?, ?)`,
          [
            Number(shipment.id),
            `${String(shipment.origin_city)} Hub (${String(shipment.origin_pincode)})`,
            'Returned shipment delivered back to shipper origin dock',
            user.name,
          ]
        );

        const updated = db.queryOne(`${SHIPMENT_SELECT} WHERE s.id = ?`, [Number(shipment.id)])!;
        return {
          shipment: formatShipmentRow(updated, true),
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
