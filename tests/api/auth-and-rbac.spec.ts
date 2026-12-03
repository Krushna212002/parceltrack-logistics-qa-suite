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

  test('supports public merchant registration, blocks role escalation and duplicate email (409), and enforces admin-only user management (403)', async ({ request }) => {
    const m1 = await loginToken(request, 'dispatch@sahyadrielec.in', 'Merchant@123');
    const rider = await loginToken(request, 'rider@parceltrack.in', 'Rider@123');
    const admin = await loginToken(request, 'omkar@parceltrack.in', 'Admin@123');

    // Invalid input -> 400
    const badReg = await request.post('/api/auth/register', {
      data: {
        name: 'Bad User',
        companyName: 'Bad Co',
        city: 'Pune',
        email: 'not-an-email',
        password: '123',
      },
    });
    expect(badReg.status()).toBe(400);

    // Public signup always forces role MERCHANT even if client passes role: ADMIN
    const uniqueEmail = `signup.${Date.now()}@westerntraders.in`;
    const regRes = await request.post('/api/auth/register', {
      data: {
        name: 'Priya Kulkarni',
        companyName: 'Western Traders',
        city: 'Pune',
        email: uniqueEmail,
        password: 'Signup@123',
        role: 'ADMIN',
      },
    });
    expect(regRes.status()).toBe(201);
    const regJson = await regRes.json();
    expect(regJson.user.role).toBe('MERCHANT');
    expect(regJson.user.walletBalance).toBe(10000);

    // Duplicate email -> 409
    const dupReg = await request.post('/api/auth/register', {
      data: {
        name: 'Priya Clone',
        companyName: 'Western Traders',
        city: 'Pune',
        email: uniqueEmail,
        password: 'Signup@123',
      },
    });
    expect(dupReg.status()).toBe(409);

    // Newly registered merchant can immediately log in
    const newLogin = await loginToken(request, uniqueEmail, 'Signup@123');
    expect(newLogin.user.role).toBe('MERCHANT');

    // Merchant & Rider blocked (403) from /api/admin/users
    expect(
      (
        await request.get('/api/admin/users', {
          headers: { Authorization: `Bearer ${m1.token}` },
        })
      ).status()
    ).toBe(403);

    expect(
      (
        await request.post('/api/admin/users', {
          headers: { Authorization: `Bearer ${rider.token}` },
          data: {
            name: 'Unauthorized',
            email: `unauth.${Date.now()}@parceltrack.in`,
            password: 'User@123',
            role: 'RIDER',
          },
        })
      ).status()
    ).toBe(403);

    // Admin lists users without password_hash and creates a new RIDER account
    const listRes = await request.get('/api/admin/users', {
      headers: { Authorization: `Bearer ${admin.token}` },
    });
    expect(listRes.status()).toBe(200);
    const listJson = await listRes.json();
    expect(Array.isArray(listJson.users)).toBe(true);
    for (const u of listJson.users) {
      expect(u.password_hash).toBeUndefined();
      expect(u.passwordHash).toBeUndefined();
    }

    const createdRiderEmail = `rider.new.${Date.now()}@parceltrack.in`;
    const createRiderRes = await request.post('/api/admin/users', {
      headers: { Authorization: `Bearer ${admin.token}` },
      data: {
        name: 'Sanket Patil',
        email: createdRiderEmail,
        password: 'RiderNew@123',
        role: 'RIDER',
        city: 'Nashik',
        hubName: 'Nashik Central Hub',
      },
    });
    expect(createRiderRes.status()).toBe(201);
    const createdRider = (await createRiderRes.json()).user;
    expect(createdRider.role).toBe('RIDER');

    const riderLogin = await loginToken(request, createdRiderEmail, 'RiderNew@123');
    expect(riderLogin.user.role).toBe('RIDER');
  });
});
