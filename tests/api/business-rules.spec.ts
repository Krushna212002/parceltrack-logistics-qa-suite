import { expect, test } from '@playwright/test';

async function loginToken(
  request: import('@playwright/test').APIRequestContext,
  email: string,
  password: string
): Promise<{ token: string; user: { id: number } }> {
  const res = await request.post('/api/auth/login', { data: { email, password } });
  expect(res.status()).toBe(200);
  return await res.json();
}

test.describe('Business Rules & Domain Invariants', () => {
  test('validates volumetric weight formula, negative inputs, and unserviceable pincodes', async ({ request }) => {
    const m1 = await loginToken(request, 'dispatch@sahyadrielec.in', 'Merchant@123');

    // (30 * 25 * 20) / 5000 = 3.0 kg volumetric > 1.2 kg actual => 6 slabs * ₹85 METRO = 510 + 8% (40.80) + 18% GST (99.14) = 649.94
    const rateRes = await request.post('/api/rates/calculate', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        originPincode: '411001',
        destPincode: '560001',
        actualWeightKg: 1.2,
        lengthCm: 30,
        widthCm: 25,
        heightCm: 20,
        paymentMode: 'PREPAID',
        codAmount: 0,
      },
    });
    expect(rateRes.status()).toBe(200);
    const rate = await rateRes.json();
    expect(rate.volumetricWeightKg).toBe(3);
    expect(rate.chargeableWeightKg).toBe(3);
    expect(rate.baseFreight).toBe(510);
    expect(rate.fuelSurcharge).toBe(40.8);
    expect(rate.gstAmount).toBe(99.14);
    expect(rate.totalCharge).toBe(649.94);

    // Reject <= 0 weight / dimensions
    for (const bad of [
      { actualWeightKg: 0, lengthCm: 10, widthCm: 10, heightCm: 10 },
      { actualWeightKg: -2, lengthCm: 10, widthCm: 10, heightCm: 10 },
      { actualWeightKg: 1, lengthCm: 0, widthCm: 10, heightCm: 10 },
    ]) {
      const r = await request.post('/api/rates/calculate', {
        headers: { Authorization: `Bearer ${m1.token}` },
        data: {
          originPincode: '411001',
          destPincode: '560001',
          paymentMode: 'PREPAID',
          codAmount: 0,
          ...bad,
        },
      });
      expect(r.status()).toBe(400);
    }

    // Reject non-serviceable pincode 999999
    const unserv = await request.post('/api/rates/calculate', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        originPincode: '411001',
        destPincode: '999999',
        actualWeightKg: 1,
        lengthCm: 10,
        widthCm: 10,
        heightCm: 10,
        paymentMode: 'PREPAID',
        codAmount: 0,
      },
    });
    expect(unserv.status()).toBe(400);
  });

  test('enforces 409 state-machine guards, double-COD settlement block, claim validation & zero-PII public track', async ({ request }) => {
    const m1 = await loginToken(request, 'dispatch@sahyadrielec.in', 'Merchant@123');
    const admin = await loginToken(request, 'omkar@parceltrack.in', 'Admin@123');

    // Book a COD shipment
    const bookRes = await request.post('/api/shipments', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        originPincode: '411001',
        destPincode: '422001',
        receiverName: 'Rule Guard Receiver',
        receiverPhone: '9822098765',
        receiverAddress: 'MG Road, Nashik',
        paymentMode: 'COD',
        codAmount: 1000,
        declaredValue: 1000,
        actualWeightKg: 1.0,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      },
    });
    expect(bookRes.status()).toBe(201);
    const ship = (await bookRes.json()).shipment;

    // 409 on status skip BOOKED -> DELIVERED
    const skipRes = await request.post(`/api/shipments/${ship.awbNumber}/scan`, {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: { nextStatus: 'DELIVERED', otp: ship.deliveryOtp },
    });
    expect(skipRes.status()).toBe(409);

    // Advance BOOKED -> PICKED_UP
    const pickupRes = await request.post(`/api/shipments/${ship.awbNumber}/scan`, {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: { nextStatus: 'PICKED_UP' },
    });
    expect(pickupRes.status()).toBe(200);

    // 409 on cancel after PICKED_UP
    const lateCancel = await request.post(`/api/shipments/${ship.awbNumber}/cancel`, {
      headers: { Authorization: `Bearer ${m1.token}` },
    });
    expect(lateCancel.status()).toBe(409);

    // Complete 7-step delivery
    for (const step of ['ORIGIN_HUB', 'IN_TRANSIT', 'DEST_HUB', 'OUT_FOR_DELIVERY']) {
      expect(
        (
          await request.post(`/api/shipments/${ship.awbNumber}/scan`, {
            headers: { Authorization: `Bearer ${admin.token}` },
            data: { nextStatus: step },
          })
        ).status()
      ).toBe(200);
    }
    expect(
      (
        await request.post(`/api/shipments/${ship.awbNumber}/scan`, {
          headers: { Authorization: `Bearer ${admin.token}` },
          data: { nextStatus: 'DELIVERED', otp: ship.deliveryOtp },
        })
      ).status()
    ).toBe(200);

    // Settle COD once -> 201; second attempt -> 409 double-settlement guard
    const settle1 = await request.post('/api/cod/settle', {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: { merchantId: m1.user.id, awbNumbers: [ship.awbNumber] },
    });
    expect(settle1.status()).toBe(201);

    const settle2 = await request.post('/api/cod/settle', {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: { merchantId: m1.user.id, awbNumbers: [ship.awbNumber] },
    });
    expect(settle2.status()).toBe(409);

    // Claim > declaredValue -> 400
    const badClaim = await request.post('/api/claims', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        awbNumber: ship.awbNumber,
        claimType: 'DAMAGED',
        claimAmount: 1500,
        reason: 'Exceeds declared value',
      },
    });
    expect(badClaim.status()).toBe(400);

    // Valid claim -> 201; duplicate claim on same AWB -> 409
    const goodClaim = await request.post('/api/claims', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        awbNumber: ship.awbNumber,
        claimType: 'DAMAGED',
        claimAmount: 400,
        reason: 'Inner casing cracked',
      },
    });
    expect(goodClaim.status()).toBe(201);

    const dupClaim = await request.post('/api/claims', {
      headers: { Authorization: `Bearer ${m1.token}` },
      data: {
        awbNumber: ship.awbNumber,
        claimType: 'DAMAGED',
        claimAmount: 200,
        reason: 'Duplicate claim attempt',
      },
    });
    expect(dupClaim.status()).toBe(409);

    // Public tracking zero-PII contract check
    const pubTrack = await request.get(`/api/track/${ship.awbNumber}`);
    expect(pubTrack.status()).toBe(200);
    const pubJson = await pubTrack.json();
    expect(pubJson.awbNumber).toBe(ship.awbNumber);
    expect(pubJson.status).toBe('DELIVERED');
    for (const forbidden of [
      'deliveryOtp',
      'delivery_otp',
      'merchantId',
      'merchant_id',
      'receiverPhone',
      'receiver_phone',
      'receiverAddress',
      'receiver_address',
      'walletBalance',
      'totalCharge',
    ]) {
      expect(pubJson[forbidden]).toBeUndefined();
    }
  });
});
