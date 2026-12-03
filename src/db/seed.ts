import fs from 'fs';
import { DatabaseClient, getDb, getDbPath, resetCachedDb } from './database';
import { computeRateBreakdown, PincodeZoneRow, round2 } from '../services/rateEngine';
import { hashPassword } from '../utils/crypto';

interface SeedShipmentSpec {
  awbNumber: string;
  merchantEmail: string;
  riderEmail: string | null;
  originPincode: string;
  destPincode: string;
  receiverName: string;
  receiverPhone: string;
  receiverAddress: string;
  paymentMode: 'PREPAID' | 'COD';
  codAmount: number;
  declaredValue: number;
  actualWeightKg: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  status: 'BOOKED' | 'IN_TRANSIT' | 'OUT_FOR_DELIVERY' | 'DELIVERED';
  deliveryOtp: string;
  events: Array<{
    status: string;
    location: string;
    remarks: string;
    actorName: string;
    hoursAgo: number;
  }>;
}

function isoHoursAgo(hoursAgo: number): string {
  const date = new Date(Date.now() - hoursAgo * 3600 * 1000);
  return date.toISOString().replace('T', ' ').slice(0, 19);
}

function futureDateDays(days: number): string {
  const date = new Date(Date.now() + days * 86400 * 1000);
  return date.toISOString().slice(0, 10);
}

export function seedDatabase(db: DatabaseClient): void {
  db.transaction(() => {
    db.run('DELETE FROM tracking_events');
    db.run('DELETE FROM claims');
    db.run('DELETE FROM cod_batches');
    db.run('DELETE FROM wallet_transactions');
    db.run('DELETE FROM shipments');
    db.run('DELETE FROM pincode_zones');
    db.run('DELETE FROM users');
    db.run(
      "DELETE FROM sqlite_sequence WHERE name IN ('users','shipments','tracking_events','wallet_transactions','cod_batches','claims')"
    );

    const insertUser = `
      INSERT INTO users (name, email, password_hash, role, company_name, hub_name, city, wallet_balance)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `;

    db.run(insertUser, [
      'Omkar Pendharkar',
      'omkar@parceltrack.in',
      hashPassword('Admin@123'),
      'ADMIN',
      'ParcelTrack Logistics Pvt Ltd',
      'Nashik Central Hub',
      'Nashik',
      0,
    ]);

    db.run(insertUser, [
      'Sahyadri Electronics',
      'dispatch@sahyadrielec.in',
      hashPassword('Merchant@123'),
      'MERCHANT',
      'Sahyadri Electronics',
      'Pune Hub',
      'Pune',
      50000,
    ]);

    db.run(insertUser, [
      'Deccan Apparels',
      'ops@deccanapparels.in',
      hashPassword('Merchant@123'),
      'MERCHANT',
      'Deccan Apparels',
      'Mumbai Hub',
      'Mumbai',
      35000,
    ]);

    db.run(insertUser, [
      'Rohan Jadhav',
      'rider@parceltrack.in',
      hashPassword('Rider@123'),
      'RIDER',
      'ParcelTrack Field Ops',
      'Nashik Central Hub',
      'Nashik',
      0,
    ]);

    const pincodes: Array<[string, string, string, string, number, number, number]> = [
      ['422001', 'Nashik', 'Maharashtra', 'LOCAL', 1, 1, 1],
      ['411001', 'Pune', 'Maharashtra', 'REGIONAL', 1, 1, 2],
      ['400001', 'Mumbai', 'Maharashtra', 'METRO', 1, 1, 2],
      ['560001', 'Bengaluru', 'Karnataka', 'METRO', 1, 1, 3],
      ['110001', 'Delhi', 'Delhi', 'METRO', 1, 1, 3],
      ['440001', 'Nagpur', 'Maharashtra', 'REGIONAL', 1, 1, 2],
      ['380001', 'Ahmedabad', 'Gujarat', 'REGIONAL', 1, 1, 2],
      ['500001', 'Hyderabad', 'Telangana', 'METRO', 1, 1, 2],
      ['781001', 'Guwahati', 'Assam', 'REMOTE', 1, 1, 5],
      ['194101', 'Leh', 'Ladakh', 'REMOTE', 1, 0, 7],
      ['422999', 'Igatpuri Outskirts', 'Maharashtra', 'LOCAL', 0, 0, 3],
      ['999999', 'Unserviceable Test Zone', 'Other', 'REMOTE', 0, 0, 7],
    ];

    for (const p of pincodes) {
      db.run(
        `INSERT INTO pincode_zones (pincode, city, state, zone, serviceable, cod_allowed, sla_days)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        p
      );
    }

    const userMap = new Map<string, number>();
    for (const u of db.queryAll<{ id: number; email: string }>('SELECT id, email FROM users')) {
      userMap.set(u.email, Number(u.id));
    }

    const zoneMap = new Map<string, PincodeZoneRow>();
    for (const z of db.queryAll('SELECT * FROM pincode_zones')) {
      zoneMap.set(String(z.pincode), {
        pincode: String(z.pincode),
        city: String(z.city),
        state: String(z.state),
        zone: String(z.zone) as PincodeZoneRow['zone'],
        serviceable: Number(z.serviceable),
        cod_allowed: Number(z.cod_allowed),
        sla_days: Number(z.sla_days),
      });
    }

    const seededShipments: SeedShipmentSpec[] = [
      {
        awbNumber: 'PTK2026100001',
        merchantEmail: 'dispatch@sahyadrielec.in',
        riderEmail: 'rider@parceltrack.in',
        originPincode: '411001',
        destPincode: '422001',
        receiverName: 'Kulkarni Hardware Stores',
        receiverPhone: '9822011223',
        receiverAddress: 'Shop 14, MG Road, Near Panchavati, Nashik 422001',
        paymentMode: 'PREPAID',
        codAmount: 0,
        declaredValue: 4500,
        actualWeightKg: 1.2,
        lengthCm: 25,
        widthCm: 20,
        heightCm: 15,
        status: 'DELIVERED',
        deliveryOtp: '4821',
        events: [
          {
            status: 'BOOKED',
            location: 'Pune Hub (411001)',
            remarks: 'Shipment manifest created by Sahyadri Electronics',
            actorName: 'Sahyadri Electronics',
            hoursAgo: 52,
          },
          {
            status: 'PICKED_UP',
            location: 'Pune Hub (411001)',
            remarks: 'Parcel scanned and picked up from merchant dock',
            actorName: 'Pune Pickup Team',
            hoursAgo: 48,
          },
          {
            status: 'IN_TRANSIT',
            location: 'Nashik Central Hub (422001)',
            remarks: 'Linehaul arrived and sorted for last-mile dispatch',
            actorName: 'Omkar Pendharkar',
            hoursAgo: 26,
          },
          {
            status: 'OUT_FOR_DELIVERY',
            location: 'Nashik Central Hub (422001)',
            remarks: 'Assigned to field rider Rohan Jadhav',
            actorName: 'Rohan Jadhav',
            hoursAgo: 18,
          },
          {
            status: 'DELIVERED',
            location: 'Nashik (422001)',
            remarks: 'Delivered to receiver with OTP verification',
            actorName: 'Rohan Jadhav',
            hoursAgo: 15,
          },
        ],
      },
      {
        awbNumber: 'PTK2026100002',
        merchantEmail: 'dispatch@sahyadrielec.in',
        riderEmail: 'rider@parceltrack.in',
        originPincode: '411001',
        destPincode: '560001',
        receiverName: 'Ananya Rao',
        receiverPhone: '9900112233',
        receiverAddress: '42 Residency Road, Ashok Nagar, Bengaluru 560001',
        paymentMode: 'COD',
        codAmount: 2499,
        declaredValue: 2499,
        actualWeightKg: 0.8,
        lengthCm: 22,
        widthCm: 16,
        heightCm: 10,
        status: 'OUT_FOR_DELIVERY',
        deliveryOtp: '7394',
        events: [
          {
            status: 'BOOKED',
            location: 'Pune Hub (411001)',
            remarks: 'COD order booked (collectible ₹2,499)',
            actorName: 'Sahyadri Electronics',
            hoursAgo: 40,
          },
          {
            status: 'PICKED_UP',
            location: 'Pune Hub (411001)',
            remarks: 'Picked up and weighed at origin scan',
            actorName: 'Pune Pickup Team',
            hoursAgo: 36,
          },
          {
            status: 'IN_TRANSIT',
            location: 'Bengaluru Metro Hub (560001)',
            remarks: 'Reached Bengaluru sortation center',
            actorName: 'Bengaluru Linehaul',
            hoursAgo: 12,
          },
          {
            status: 'OUT_FOR_DELIVERY',
            location: 'Bengaluru Metro Hub (560001)',
            remarks: 'Out for delivery with field executive',
            actorName: 'Rohan Jadhav',
            hoursAgo: 3,
          },
        ],
      },
      {
        awbNumber: 'PTK2026100003',
        merchantEmail: 'dispatch@sahyadrielec.in',
        riderEmail: null,
        originPincode: '411001',
        destPincode: '110001',
        receiverName: 'Vikram Malhotra',
        receiverPhone: '9811223344',
        receiverAddress: 'B-18 Connaught Place, New Delhi 110001',
        paymentMode: 'PREPAID',
        codAmount: 0,
        declaredValue: 6800,
        actualWeightKg: 2.1,
        lengthCm: 30,
        widthCm: 25,
        heightCm: 18,
        status: 'IN_TRANSIT',
        deliveryOtp: '5519',
        events: [
          {
            status: 'BOOKED',
            location: 'Pune Hub (411001)',
            remarks: 'Shipment manifest created',
            actorName: 'Sahyadri Electronics',
            hoursAgo: 28,
          },
          {
            status: 'PICKED_UP',
            location: 'Pune Hub (411001)',
            remarks: 'Collected from Sahyadri Electronics warehouse',
            actorName: 'Pune Pickup Team',
            hoursAgo: 24,
          },
          {
            status: 'IN_TRANSIT',
            location: 'Nashik Central Hub (422001)',
            remarks: 'Bagged for Delhi air-cargo linehaul',
            actorName: 'Omkar Pendharkar',
            hoursAgo: 8,
          },
        ],
      },
      {
        awbNumber: 'PTK2026100004',
        merchantEmail: 'ops@deccanapparels.in',
        riderEmail: null,
        originPincode: '400001',
        destPincode: '380001',
        receiverName: 'Patel Fashion Mart',
        receiverPhone: '9825098765',
        receiverAddress: '108 CG Road, Navrangpura, Ahmedabad 380001',
        paymentMode: 'COD',
        codAmount: 1850,
        declaredValue: 1850,
        actualWeightKg: 0.9,
        lengthCm: 28,
        widthCm: 22,
        heightCm: 8,
        status: 'BOOKED',
        deliveryOtp: '6102',
        events: [
          {
            status: 'BOOKED',
            location: 'Mumbai Hub (400001)',
            remarks: 'Shipment booked, awaiting pickup scan',
            actorName: 'Deccan Apparels',
            hoursAgo: 2,
          },
        ],
      },
      {
        awbNumber: 'PTK2026100005',
        merchantEmail: 'ops@deccanapparels.in',
        riderEmail: null,
        originPincode: '400001',
        destPincode: '781001',
        receiverName: 'Brahmaputra Outfitters',
        receiverPhone: '9435012345',
        receiverAddress: 'GS Road, Christian Basti, Guwahati 781001',
        paymentMode: 'PREPAID',
        codAmount: 0,
        declaredValue: 5200,
        actualWeightKg: 1.5,
        lengthCm: 32,
        widthCm: 24,
        heightCm: 14,
        status: 'IN_TRANSIT',
        deliveryOtp: '8420',
        events: [
          {
            status: 'BOOKED',
            location: 'Mumbai Hub (400001)',
            remarks: 'Shipment manifest created',
            actorName: 'Deccan Apparels',
            hoursAgo: 30,
          },
          {
            status: 'PICKED_UP',
            location: 'Mumbai Hub (400001)',
            remarks: 'Picked up from Deccan Apparels Lower Parel dock',
            actorName: 'Mumbai Pickup Team',
            hoursAgo: 25,
          },
          {
            status: 'IN_TRANSIT',
            location: 'Nagpur Transit Hub (440001)',
            remarks: 'In transit towards Guwahati Regional Hub',
            actorName: 'Nagpur Sortation',
            hoursAgo: 9,
          },
        ],
      },
    ];

    // Calculate total debits per merchant so their post-seed wallet balance equals 50000 and 35000
    const targetFinalBalance = new Map<string, number>([
      ['dispatch@sahyadrielec.in', 50000],
      ['ops@deccanapparels.in', 35000],
    ]);

    const computedList = seededShipments.map((spec) => {
      const rate = computeRateBreakdown(
        {
          originPincode: spec.originPincode,
          destPincode: spec.destPincode,
          actualWeightKg: spec.actualWeightKg,
          lengthCm: spec.lengthCm,
          widthCm: spec.widthCm,
          heightCm: spec.heightCm,
          paymentMode: spec.paymentMode,
          codAmount: spec.codAmount,
        },
        zoneMap.get(spec.originPincode),
        zoneMap.get(spec.destPincode)
      );
      return { spec, rate };
    });

    const merchantDebitTotals = new Map<string, number>();
    for (const { spec, rate } of computedList) {
      merchantDebitTotals.set(
        spec.merchantEmail,
        round2((merchantDebitTotals.get(spec.merchantEmail) || 0) + rate.totalCharge)
      );
    }

    const runningBalance = new Map<string, number>();
    for (const [email, finalBal] of targetFinalBalance.entries()) {
      const merchantId = userMap.get(email)!;
      const debits = merchantDebitTotals.get(email) || 0;
      const openingRecharge = round2(finalBal + debits);
      runningBalance.set(email, openingRecharge);

      db.run(
        `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes, created_at)
         VALUES (?, NULL, 'RECHARGE', ?, ?, ?, ?)`,
        [
          merchantId,
          openingRecharge,
          openingRecharge,
          'Opening wallet balance deposit (NEFT)',
          isoHoursAgo(72),
        ]
      );
    }

    for (const { spec, rate } of computedList) {
      const merchantId = userMap.get(spec.merchantEmail)!;
      const riderId = spec.riderEmail ? userMap.get(spec.riderEmail)! : null;
      const createdAt = isoHoursAgo(spec.events[0].hoursAgo);
      const updatedAt = isoHoursAgo(spec.events[spec.events.length - 1].hoursAgo);
      const promisedDate = futureDateDays(rate.slaDays);

      const res = db.run(
        `INSERT INTO shipments (
          awb_number, merchant_id, rider_id, origin_pincode, dest_pincode, zone,
          receiver_name, receiver_phone, receiver_address, payment_mode, cod_amount,
          declared_value, actual_weight_kg, length_cm, width_cm, height_cm,
          volumetric_weight_kg, chargeable_weight_kg, base_freight, fuel_surcharge,
          cod_fee, gst_amount, total_charge, status, delivery_otp, ndr_attempts,
          promised_date, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
        [
          spec.awbNumber,
          merchantId,
          riderId,
          spec.originPincode,
          spec.destPincode,
          rate.zone,
          spec.receiverName,
          spec.receiverPhone,
          spec.receiverAddress,
          spec.paymentMode,
          spec.codAmount,
          spec.declaredValue,
          rate.actualWeightKg,
          spec.lengthCm,
          spec.widthCm,
          spec.heightCm,
          rate.volumetricWeightKg,
          rate.chargeableWeightKg,
          rate.baseFreight,
          rate.fuelSurcharge,
          rate.codFee,
          rate.gstAmount,
          rate.totalCharge,
          spec.status,
          spec.deliveryOtp,
          promisedDate,
          createdAt,
          updatedAt,
        ]
      );

      const shipmentId = res.lastInsertRowid;
      for (const ev of spec.events) {
        db.run(
          `INSERT INTO tracking_events (shipment_id, status, location, remarks, actor_name, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
          [shipmentId, ev.status, ev.location, ev.remarks, ev.actorName, isoHoursAgo(ev.hoursAgo)]
        );
      }

      const nextBal = round2((runningBalance.get(spec.merchantEmail) || 0) - rate.totalCharge);
      runningBalance.set(spec.merchantEmail, nextBal);

      db.run(
        `INSERT INTO wallet_transactions (merchant_id, awb_number, tx_type, amount, balance_after, notes, created_at)
         VALUES (?, ?, 'SHIPMENT_DEBIT', ?, ?, ?, ?)`,
        [
          merchantId,
          spec.awbNumber,
          -rate.totalCharge,
          nextBal,
          `Freight charge for ${spec.awbNumber} (${rate.originCity} -> ${rate.destCity})`,
          createdAt,
        ]
      );
    }

    for (const [email, finalBal] of targetFinalBalance.entries()) {
      const merchantId = userMap.get(email)!;
      const computedFinal = round2(runningBalance.get(email) || 0);
      db.run('UPDATE users SET wallet_balance = ? WHERE id = ?', [
        Math.abs(computedFinal - finalBal) < 0.01 ? finalBal : computedFinal,
        merchantId,
      ]);
    }
  });
}

async function runCliSeed(): Promise<void> {
  const dbPath = getDbPath();
  resetCachedDb();
  if (fs.existsSync(dbPath)) {
    fs.unlinkSync(dbPath);
  }
  const db = await getDb(true);
  seedDatabase(db);
  console.log(`ParcelTrack database seeded at ${dbPath}`);
  db.close();
  resetCachedDb();
}

if (require.main === module) {
  runCliSeed().catch((err) => {
    console.error('Failed to seed database:', err);
    process.exit(1);
  });
}
