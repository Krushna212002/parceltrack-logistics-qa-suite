import fs from 'fs';
import path from 'path';
import initSqlJs from 'sql.js';
import { expect, test } from '@playwright/test';

async function loginToken(
  request: import('@playwright/test').APIRequestContext,
  email: string,
  password: string
): Promise<{ token: string; user: { id: number; walletBalance: number } }> {
  const res = await request.post('/api/auth/login', { data: { email, password } });
  expect(res.status()).toBe(200);
  return await res.json();
}

test.describe('SQLite Ledger Reconciliation & Integrity', () => {
  test('reconciles wallet_balance, cod_batches JOIN, and tracking_events directly against data/parceltrack.db', async ({ request }) => {
    const m1 = await loginToken(request, 'dispatch@sahyadrielec.in', 'Merchant@123');
    const admin = await loginToken(request, 'omkar@parceltrack.in', 'Admin@123');
    const rider = await loginToken(request, 'rider@parceltrack.in', 'Rider@123');

    // 1. Book + Cancel Refund
    const bookCancelRes = await request.post('/api/shipments', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        originPincode: '411001',
        destPincode: '422001',
        receiverName: 'SQL Cancel Test',
        receiverPhone: '9822011111',
        receiverAddress: 'Nashik Road',
        paymentMode: 'PREPAID',
        codAmount: 0,
        declaredValue: 1000,
        actualWeightKg: 1.0,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      },
    });
    expect(bookCancelRes.status()).toBe(201);
    const awbCancel = (await bookCancelRes.json()).shipment.awbNumber;
    expect(
      (
        await request.post(`/api/shipments/${awbCancel}/cancel`, {
          headers: { Authorization: `Bearer ${m1.token}` },
        })
      ).status()
    ).toBe(200);

    // 2. Book + Scan to OUT_FOR_DELIVERY + 3 NDR -> Auto-RTO
    const bookRtoRes = await request.post('/api/shipments', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        originPincode: '411001',
        destPincode: '422001',
        receiverName: 'SQL RTO Test',
        receiverPhone: '9822022222',
        receiverAddress: 'CIDCO, Nashik',
        paymentMode: 'PREPAID',
        codAmount: 0,
        declaredValue: 1500,
        actualWeightKg: 1.0,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      },
    });
    expect(bookRtoRes.status()).toBe(201);
    const awbRto = (await bookRtoRes.json()).shipment.awbNumber;

    for (const s of ['PICKED_UP', 'ORIGIN_HUB', 'IN_TRANSIT', 'DEST_HUB', 'OUT_FOR_DELIVERY']) {
      expect(
        (
          await request.post(`/api/shipments/${awbRto}/scan`, {
            headers: { Authorization: `Bearer ${rider.token}` },
            data: { nextStatus: s },
          })
        ).status()
      ).toBe(200);
    }
    for (let i = 0; i < 3; i += 1) {
      expect(
        (
          await request.post(`/api/shipments/${awbRto}/ndr`, {
            headers: { Authorization: `Bearer ${rider.token}` },
            data: { reason: 'CUSTOMER_UNAVAILABLE' },
          })
        ).status()
      ).toBe(200);
    }

    // 3. Book COD + Deliver + Settle COD Batch + Approve Claim
    const bookCodRes = await request.post('/api/shipments', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        originPincode: '411001',
        destPincode: '422001',
        receiverName: 'SQL COD Claim Test',
        receiverPhone: '9822033333',
        receiverAddress: 'Satpur, Nashik',
        paymentMode: 'COD',
        codAmount: 2200,
        declaredValue: 2200,
        actualWeightKg: 1.0,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      },
    });
    expect(bookCodRes.status()).toBe(201);
    const codShip = (await bookCodRes.json()).shipment;

    for (const s of ['PICKED_UP', 'ORIGIN_HUB', 'IN_TRANSIT', 'DEST_HUB', 'OUT_FOR_DELIVERY']) {
      expect(
        (
          await request.post(`/api/shipments/${codShip.awbNumber}/scan`, {
            headers: { Authorization: `Bearer ${admin.token}` },
            data: { nextStatus: s },
          })
        ).status()
      ).toBe(200);
    }
    expect(
      (
        await request.post(`/api/shipments/${codShip.awbNumber}/scan`, {
          headers: { Authorization: `Bearer ${admin.token}` },
          data: { nextStatus: 'DELIVERED', otp: codShip.deliveryOtp },
        })
      ).status()
    ).toBe(200);

    const settleRes = await request.post('/api/cod/settle', {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: { merchantId: m1.user.id, awbNumbers: [codShip.awbNumber] },
    });
    expect(settleRes.status()).toBe(201);
    const settledBatchCode = (await settleRes.json()).batch.batchCode;

    const claimRes = await request.post('/api/claims', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        awbNumber: codShip.awbNumber,
        claimType: 'SHORT_DELIVERY',
        claimAmount: 650,
        reason: 'Missing accessory item',
      },
    });
    expect(claimRes.status()).toBe(201);
    const claimId = (await claimRes.json()).claim.id;

    expect(
      (
        await request.patch(`/api/claims/${claimId}/decision`, {
          headers: { Authorization: `Bearer ${admin.token}` },
          data: { decision: 'APPROVED', resolutionNotes: 'SQL test approval' },
        })
      ).status()
    ).toBe(200);

    // Open SQLite DB directly via sql.js and run real SQL reconciliation queries
    const wasmPath = require.resolve('sql.js/dist/sql-wasm.wasm');
    const SQL = await initSqlJs({ locateFile: () => wasmPath });
    const dbPath = path.resolve(process.cwd(), 'data', 'parceltrack.db');
    const db = new SQL.Database(fs.readFileSync(dbPath));

    try {
      // A. Exact paisa reconciliation: users.wallet_balance === SUM(wallet_transactions.amount)
      const reconStmt = db.prepare(`
        SELECT
          u.id AS merchant_id,
          u.email AS email,
          ROUND(u.wallet_balance, 2) AS stored_balance,
          ROUND(COALESCE(SUM(wt.amount), 0), 2) AS ledger_sum
        FROM users u
        INNER JOIN wallet_transactions wt ON wt.merchant_id = u.id
        WHERE u.role = 'MERCHANT'
        GROUP BY u.id, u.email, u.wallet_balance
      `);
      let merchantRows = 0;
      while (reconStmt.step()) {
        const row = reconStmt.getAsObject() as {
          email: string;
          stored_balance: number;
          ledger_sum: number;
        };
        merchantRows += 1;
        expect(Number(row.stored_balance).toFixed(2)).toBe(Number(row.ledger_sum).toFixed(2));
      }
      reconStmt.free();
      expect(merchantRows).toBeGreaterThanOrEqual(2);

      // B. GROUP BY tx_type confirms all ledger types are recorded
      const typeStmt = db.prepare(`
        SELECT tx_type, COUNT(*) AS tx_count
        FROM wallet_transactions
        WHERE merchant_id = ?
        GROUP BY tx_type
      `);
      typeStmt.bind([m1.user.id]);
      const txCounts = new Map<string, number>();
      while (typeStmt.step()) {
        const r = typeStmt.getAsObject() as { tx_type: string; tx_count: number };
        txCounts.set(r.tx_type, Number(r.tx_count));
      }
      typeStmt.free();
      for (const expectedType of [
        'RECHARGE',
        'SHIPMENT_DEBIT',
        'CANCEL_REFUND',
        'RTO_DEBIT',
        'COD_REMITTANCE',
        'CLAIM_PAYOUT',
      ]) {
        expect(txCounts.get(expectedType) || 0).toBeGreaterThanOrEqual(1);
      }

      // C. INNER JOIN cod_batches <-> shipments reconciliation
      const codJoinStmt = db.prepare(`
        SELECT
          cb.batch_code,
          ROUND(cb.total_cod_amount, 2) AS batch_total,
          COUNT(s.id) AS linked_count,
          ROUND(SUM(s.cod_amount), 2) AS shipments_sum
        FROM cod_batches cb
        INNER JOIN shipments s ON s.cod_batch_id = cb.id
        WHERE cb.batch_code = ? AND s.cod_settled = 1
        GROUP BY cb.id, cb.batch_code, cb.total_cod_amount
      `);
      codJoinStmt.bind([settledBatchCode]);
      expect(codJoinStmt.step()).toBe(true);
      const codRow = codJoinStmt.getAsObject() as {
        batch_total: number;
        linked_count: number;
        shipments_sum: number;
      };
      codJoinStmt.free();
      expect(Number(codRow.linked_count)).toBe(1);
      expect(Number(codRow.batch_total)).toBe(2200);
      expect(Number(codRow.shipments_sum)).toBe(2200);

      // D. tracking_events count and latest status match shipments.status
      for (const expected of [
        { awb: awbCancel, status: 'CANCELLED', minEvents: 2 },
        { awb: awbRto, status: 'RTO_INITIATED', minEvents: 9 },
        { awb: codShip.awbNumber, status: 'DELIVERED', minEvents: 7 },
      ]) {
        const evStmt = db.prepare(`
          SELECT
            s.status AS shipment_status,
            COUNT(te.id) AS event_count,
            (SELECT te2.status FROM tracking_events te2 WHERE te2.shipment_id = s.id ORDER BY te2.id DESC LIMIT 1) AS latest_event_status
          FROM shipments s
          INNER JOIN tracking_events te ON te.shipment_id = s.id
          WHERE s.awb_number = ?
          GROUP BY s.id, s.status
        `);
        evStmt.bind([expected.awb]);
        expect(evStmt.step()).toBe(true);
        const evRow = evStmt.getAsObject() as {
          shipment_status: string;
          event_count: number;
          latest_event_status: string;
        };
        evStmt.free();
        expect(evRow.shipment_status).toBe(expected.status);
        expect(evRow.latest_event_status).toBe(expected.status);
        expect(Number(evRow.event_count)).toBeGreaterThanOrEqual(expected.minEvents);
      }
    } finally {
      db.close();
    }
  });
});
