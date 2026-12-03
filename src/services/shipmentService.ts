import crypto from 'crypto';
import { DatabaseClient } from '../db/database';
import {
  computeRateBreakdown,
  PaymentMode,
  PincodeZoneRow,
  RateBreakdown,
  round2,
} from './rateEngine';
import { generateDeliveryOtp } from '../utils/crypto';

export class HttpError extends Error {
  public readonly statusCode: number;
  constructor(statusCode: number, message: string) {
    super(message);
    this.statusCode = statusCode;
  }
}

export const SHIPMENT_SELECT = `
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

export function toPincodeZone(row: Record<string, unknown> | undefined): PincodeZoneRow | undefined {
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

export function syncSlaBreaches(db: DatabaseClient): void {
  db.run(
    `UPDATE shipments
     SET sla_breached = 1
     WHERE promised_date < date('now')
       AND status NOT IN ('DELIVERED', 'CANCELLED', 'RTO_DELIVERED')
       AND sla_breached = 0`
  );
}

export function formatShipmentRow(row: Record<string, unknown>, includeOtp = true) {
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
    ...(includeOtp ? { deliveryOtp: String(row.delivery_otp) } : {}),
    ndrAttempts: Number(row.ndr_attempts),
    ndrReason: row.ndr_reason ? String(row.ndr_reason) : null,
    codSettled: Number(row.cod_settled) === 1,
    codBatchId:
      row.cod_batch_id !== null && row.cod_batch_id !== undefined
        ? Number(row.cod_batch_id)
        : null,
    rtoCharge: Number(row.rto_charge || 0),
    slaBreached: Number(row.sla_breached) === 1,
    promisedDate: String(row.promised_date),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function generateUniqueAwb(db: DatabaseClient): string {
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

export function computePromisedDate(slaDays: number): string {
  const target = new Date(Date.now() + slaDays * 86400 * 1000);
  return target.toISOString().slice(0, 10);
}

export interface BookShipmentPayload {
  originPincode: string;
  destPincode: string;
  receiverName: string;
  receiverPhone: string;
  receiverAddress: string;
  paymentMode: PaymentMode;
  codAmount: number;
  declaredValue: number;
  actualWeightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
}

export function bookSingleShipment(
  db: DatabaseClient,
  merchantId: number,
  payload: BookShipmentPayload
): {
  shipment: ReturnType<typeof formatShipmentRow>;
  rateBreakdown: RateBreakdown;
  walletBalance: number;
} {
  const originPincode = payload.originPincode.trim();
  const destPincode = payload.destPincode.trim();
  const receiverName = payload.receiverName.trim();
  const receiverPhone = payload.receiverPhone.trim();
  const receiverAddress = payload.receiverAddress.trim();

  if (!originPincode || !destPincode || !receiverName || !receiverPhone || !receiverAddress) {
    throw new HttpError(
      400,
      'Origin pincode, destination pincode, receiver name, receiver phone, and receiver address are required'
    );
  }

  if (!/^[6-9]\d{9}$/.test(receiverPhone.replace(/[\s+-]/g, '').slice(-10))) {
    throw new HttpError(400, 'Receiver phone must be a valid 10-digit Indian mobile number');
  }

  const originZone = toPincodeZone(
    db.queryOne('SELECT * FROM pincode_zones WHERE pincode = ?', [originPincode])
  );
  const destZone = toPincodeZone(
    db.queryOne('SELECT * FROM pincode_zones WHERE pincode = ?', [destPincode])
  );

  if (!Number.isFinite(payload.declaredValue) || payload.declaredValue <= 0) {
    throw new HttpError(400, 'Declared value must be greater than 0');
  }

  const breakdown = computeRateBreakdown(
    {
      originPincode,
      destPincode,
      actualWeightKg: payload.actualWeightKg,
      lengthCm: payload.lengthCm,
      widthCm: payload.widthCm,
      heightCm: payload.heightCm,
      paymentMode: payload.paymentMode,
      codAmount: payload.codAmount,
    },
    originZone,
    destZone
  );

  return db.transaction(() => {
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
        ndr_reason, cod_settled, cod_batch_id, rto_charge, sla_breached,
        promised_date
      ) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BOOKED', ?, 0, NULL, 0, NULL, 0, 0, ?)`,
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
        round2(payload.declaredValue),
        breakdown.actualWeightKg,
        payload.lengthCm,
        payload.widthCm,
        payload.heightCm,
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
      shipment: formatShipmentRow(created, true),
      rateBreakdown: breakdown,
      walletBalance: newBalance,
    };
  });
}
