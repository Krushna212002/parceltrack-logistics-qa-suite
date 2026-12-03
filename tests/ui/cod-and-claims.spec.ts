import { expect, test } from '@playwright/test';
import { DashboardPage } from '../pages/DashboardPage';
import { LoginPage } from '../pages/LoginPage';

test.describe('COD Remittance Settlement & Claims Desk Workflow', () => {
  test('merchant submits claim (blocked above declared value), admin settles COD batch and approves claim', async ({ page }) => {
    const loginPage = new LoginPage(page);
    const dashboard = new DashboardPage(page);

    await loginPage.goto();
    await loginPage.quickLoginAs('merchant-1');

    // Create a fresh delivered COD shipment via API so settlement & claim are deterministic
    const bookRes = await page.request.post('/api/shipments', {
      data: {
        originPincode: '411001',
        destPincode: '422001',
        receiverName: 'COD Claim Receiver',
        receiverPhone: '9822077777',
        receiverAddress: '45 Gangapur Road, Nashik',
        paymentMode: 'COD',
        codAmount: 1500,
        declaredValue: 1500,
        actualWeightKg: 1.0,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      },
    });
    expect(bookRes.status()).toBe(201);
    const createdShip = (await bookRes.json()).shipment;

    await page.reload();
    await page.waitForTimeout(700);
    const merchantBalBefore = await dashboard.getWalletBalanceNumber();

    // Open Claims Desk -> attempt claim > declaredValue (₹1,500) -> blocked
    await dashboard.openTab('tab-merchant-claims');
    await page.getByTestId('claim-awb-select').selectOption(createdShip.awbNumber);
    await expect(page.getByTestId('claim-declared-value')).toContainText('1,500.00');
    await page.getByTestId('claim-type-select').selectOption('DAMAGED');
    await page.getByTestId('claim-amount-input').fill('2500');
    await page.getByTestId('claim-reason-input').fill('Over-declared test');
    await page.getByTestId('claim-submit-btn').click();
    await expect(page.getByTestId('claim-error')).toContainText('exceeds shipment declared value');

    // Submit valid claim of ₹800
    await page.getByTestId('claim-amount-input').fill('800');
    await page.getByTestId('claim-reason-input').fill('Outer electronics box crushed');
    await page.getByTestId('claim-submit-btn').click();
    await expect(page.getByTestId('merchant-claims-table')).toContainText(createdShip.awbNumber);
    await expect(page.getByTestId('merchant-claims-table')).toContainText('OPEN');

    await dashboard.logout();

    // Log in as Admin, scan createdShip to DELIVERED, settle COD batch, and approve claim
    await loginPage.quickLoginAs('admin');

    for (const step of ['PICKED_UP', 'ORIGIN_HUB', 'IN_TRANSIT', 'DEST_HUB', 'OUT_FOR_DELIVERY']) {
      const r = await page.request.post(`/api/shipments/${createdShip.awbNumber}/scan`, {
        data: { nextStatus: step },
      });
      expect(r.status()).toBe(200);
    }
    const delivRes = await page.request.post(`/api/shipments/${createdShip.awbNumber}/scan`, {
      data: { nextStatus: 'DELIVERED', otp: createdShip.deliveryOtp },
    });
    expect(delivRes.status()).toBe(200);

    await page.reload();

    // Settle COD Batch in Admin COD Settlement tab
    await dashboard.openTab('tab-admin-cod');
    await expect(page.getByTestId(`cod-select-${createdShip.awbNumber}`)).toBeVisible();
    await page.getByTestId('cod-settle-btn').click();
    await expect(page.getByTestId('admin-cod-batches-table')).toContainText('SETTLED');

    // Approve claim in Admin Claims Review tab
    await dashboard.openTab('tab-admin-claims');
    const claimRow = page.locator('#admin-claims-tbody tr', { hasText: createdShip.awbNumber });
    await expect(claimRow).toBeVisible();
    await claimRow.locator('input[placeholder="Decision notes"]').fill('Verified damage photo');
    await claimRow.getByRole('button', { name: 'Approve' }).click();
    await expect(claimRow).toContainText('APPROVED');

    await dashboard.logout();

    // Verify Merchant wallet increased by at least ₹1,500 (COD) + ₹800 (Claim)
    await loginPage.quickLoginAs('merchant-1');
    await page.waitForTimeout(700);
    const merchantBalAfter = await dashboard.getWalletBalanceNumber();
    expect(merchantBalAfter).toBeGreaterThanOrEqual(merchantBalBefore + 2300);
  });
});
