import { Router } from 'express';
import { DatabaseClient } from '../db/database';
import { requireAuth, requireRole } from '../middleware/auth';
import {
  computeRateBreakdown,
  PaymentMode,
  PincodeZoneRow,
  RateValidationError,
} from '../services/rateEngine';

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

export function createRatesRouter(db: DatabaseClient): Router {
  const router = Router();

  router.post('/rates/calculate', requireAuth, (req, res) => {
    try {
      const originPincode =
        typeof req.body?.originPincode === 'string' ? req.body.originPincode.trim() : '';
      const destPincode =
        typeof req.body?.destPincode === 'string' ? req.body.destPincode.trim() : '';

      if (!originPincode || !destPincode) {
        res.status(400).json({ error: 'Origin and destination pincodes are required' });
        return;
      }

      const originRow = toPincodeZone(
        db.queryOne('SELECT * FROM pincode_zones WHERE pincode = ?', [originPincode])
      );
      const destRow = toPincodeZone(
        db.queryOne('SELECT * FROM pincode_zones WHERE pincode = ?', [destPincode])
      );

      const paymentMode = (
        typeof req.body?.paymentMode === 'string' ? req.body.paymentMode.trim().toUpperCase() : ''
      ) as PaymentMode;

      const breakdown = computeRateBreakdown(
        {
          originPincode,
          destPincode,
          actualWeightKg: Number(req.body?.actualWeightKg),
          lengthCm: Number(req.body?.lengthCm),
          widthCm: Number(req.body?.widthCm),
          heightCm: Number(req.body?.heightCm),
          paymentMode,
          codAmount: paymentMode === 'COD' ? Number(req.body?.codAmount) : Number(req.body?.codAmount ?? 0),
        },
        originRow,
        destRow
      );

      res.json(breakdown);
    } catch (err) {
      if (err instanceof RateValidationError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      throw err;
    }
  });

  router.get('/pincodes', requireAuth, (req, res) => {
    const onlyServiceable = req.query.serviceable === '1' || req.query.serviceable === 'true';
    const sql = onlyServiceable
      ? 'SELECT * FROM pincode_zones WHERE serviceable = 1 ORDER BY zone, pincode'
      : 'SELECT * FROM pincode_zones ORDER BY serviceable DESC, zone, pincode';
    const rows = db.queryAll(sql).map((r) => ({
      pincode: String(r.pincode),
      city: String(r.city),
      state: String(r.state),
      zone: String(r.zone),
      serviceable: Number(r.serviceable) === 1,
      codAllowed: Number(r.cod_allowed) === 1,
      slaDays: Number(r.sla_days),
    }));
    res.json({ pincodes: rows });
  });

  router.patch('/pincodes/:pincode', requireAuth, requireRole('ADMIN'), (req, res) => {
    const rawPincode = req.params.pincode;
    const pincode = (Array.isArray(rawPincode) ? rawPincode[0] : rawPincode || '').trim();
    const existing = db.queryOne('SELECT * FROM pincode_zones WHERE pincode = ?', [pincode]);
    if (!existing) {
      res.status(404).json({ error: `Pincode ${pincode} not found` });
      return;
    }

    const nextServiceable =
      req.body?.serviceable !== undefined
        ? req.body.serviceable === true || req.body.serviceable === 1
          ? 1
          : req.body.serviceable === false || req.body.serviceable === 0
            ? 0
            : null
        : Number(existing.serviceable);

    const nextCodAllowed =
      req.body?.codAllowed !== undefined
        ? req.body.codAllowed === true || req.body.codAllowed === 1
          ? 1
          : req.body.codAllowed === false || req.body.codAllowed === 0
            ? 0
            : null
        : Number(existing.cod_allowed);

    const nextSlaDays =
      req.body?.slaDays !== undefined ? Number(req.body.slaDays) : Number(existing.sla_days);

    if (
      nextServiceable === null ||
      nextCodAllowed === null ||
      !Number.isInteger(nextSlaDays) ||
      nextSlaDays < 1 ||
      nextSlaDays > 30
    ) {
      res.status(400).json({ error: 'Invalid pincode update payload' });
      return;
    }

    db.run(
      `UPDATE pincode_zones
       SET serviceable = ?, cod_allowed = ?, sla_days = ?
       WHERE pincode = ?`,
      [nextServiceable, nextCodAllowed, nextSlaDays, pincode]
    );

    const updated = db.queryOne('SELECT * FROM pincode_zones WHERE pincode = ?', [pincode])!;
    res.json({
      pincode: {
        pincode: String(updated.pincode),
        city: String(updated.city),
        state: String(updated.state),
        zone: String(updated.zone),
        serviceable: Number(updated.serviceable) === 1,
        codAllowed: Number(updated.cod_allowed) === 1,
        slaDays: Number(updated.sla_days),
      },
    });
  });

  return router;
}
