import { expect, test } from '@playwright/test';

async function loginToken(
  request: import('@playwright/test').APIRequestContext,
  email: string,
  password: string
): Promise<{ token: string; user: { id: number; role: string } }> {
  const res = await request.post('/api/auth/login', { data: { email, password } });
  expect(res.status()).toBe(200);
  return await res.json();
}

test.describe('API Auth, JWT Validation, Cross-Merchant Isolation & RBAC', () => {
  test('rejects missing, tampered, and malformed Bearer tokens with 401', async ({ request }) => {
    const noAuth = await request.get('/api/shipments');
    expect(noAuth.status()).toBe(401);

    const malformed = await request.get('/api/auth/me', {
      headers: { Authorization: 'Bearer not-a-valid-jwt' },
    });
    expect(malformed.status()).toBe(401);

    const { token } = await loginToken(request, 'dispatch@sahyadrielec.in', 'Merchant@123');
    const parts = token.split('.');
    const tampered = `${parts[0]}.${parts[1]}.tamperedSignatureValue`;
    const tamperedRes = await request.get('/api/wallet', {
      headers: { Authorization: `Bearer ${tampered}` },
    });
    expect(tamperedRes.status()).toBe(401);
  });

  test('enforces cross-merchant 403 isolation and strict role permissions', async ({ request }) => {
    const m1 = await loginToken(request, 'dispatch@sahyadrielec.in', 'Merchant@123');
    const m2 = await loginToken(request, 'ops@deccanapparels.in', 'Merchant@123');
    const admin = await loginToken(request, 'omkar@parceltrack.in', 'Admin@123');
    const rider = await loginToken(request, 'rider@parceltrack.in', 'Rider@123');

    // Merchant 2 books a shipment
    const m2Book = await request.post('/api/shipments', {
      headers: { Authorization: `Bearer ${m2.token}` },
      data: {
        originPincode: '400001',
        destPincode: '380001',
        receiverName: 'Isolated M2 Consignee',
        receiverPhone: '9825011223',
        receiverAddress: 'Navrangpura, Ahmedabad',
        paymentMode: 'PREPAID',
        codAmount: 0,
        declaredValue: 2000,
        actualWeightKg: 1.0,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      },
    });
    expect(m2Book.status()).toBe(201);
    const m2Awb = (await m2Book.json()).shipment.awbNumber;

    // Merchant 1 cannot view, download label, cancel, or file claim on Merchant 2's AWB
    expect(
      (
        await request.get(`/api/shipments/${m2Awb}`, {
          headers: { Authorization: `Bearer ${m1.token}` },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.get(`/api/shipments/${m2Awb}/label`, {
          headers: { Authorization: `Bearer ${m1.token}` },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.post(`/api/shipments/${m2Awb}/cancel`, {
          headers: { Authorization: `Bearer ${m1.token}` },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.post('/api/claims', {
          headers: { Authorization: `Bearer ${m1.token}` },
          data: {
            awbNumber: m2Awb,
            claimType: 'DAMAGED',
            claimAmount: 500,
            reason: 'Cross-merchant hijack test',
          },
        })
      ).status()
    ).toBe(403);

    // Merchant cannot scan, settle COD, approve claims, or toggle pincodes
    expect(
      (
        await request.post(`/api/shipments/${m2Awb}/scan`, {
          headers: { Authorization: `Bearer ${m2.token}` },
          data: { nextStatus: 'PICKED_UP' },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.post('/api/cod/settle', {
          headers: { Authorization: `Bearer ${m1.token}` },
          data: { merchantId: m1.user.id, awbNumbers: ['PTK2026100006'] },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.patch('/api/claims/1/decision', {
          headers: { Authorization: `Bearer ${m1.token}` },
          data: { decision: 'APPROVED' },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.patch('/api/pincodes/422001', {
          headers: { Authorization: `Bearer ${m1.token}` },
          data: { serviceable: false },
        })
      ).status()
    ).toBe(403);

    // Rider cannot book or settle COD or upload bulk CSV
    expect(
      (
        await request.post('/api/shipments', {
          headers: { Authorization: `Bearer ${rider.token}` },
          data: {
            originPincode: '411001',
            destPincode: '422001',
            receiverName: 'Rider Test',
            receiverPhone: '9822012345',
            receiverAddress: 'Nashik',
            paymentMode: 'PREPAID',
            codAmount: 0,
            declaredValue: 1000,
            actualWeightKg: 1,
            lengthCm: 10,
            widthCm: 10,
            heightCm: 10,
          },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.post('/api/cod/settle', {
          headers: { Authorization: `Bearer ${rider.token}` },
          data: { merchantId: m1.user.id, awbNumbers: ['PTK2026100006'] },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.post('/api/shipments/bulk-csv', {
          headers: { Authorization: `Bearer ${admin.token}` },
          data: { csvContent: '' },
        })
      ).status()
    ).toBe(403);
  });
});
