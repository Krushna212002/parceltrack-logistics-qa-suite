import { expect, test } from '@playwright/test';
import { DashboardPage } from '../pages/DashboardPage';
import { LoginPage } from '../pages/LoginPage';

test.describe('7-Step Hub Scan, OTP Delivery & 3-Attempt Auto-RTO', () => {
  test('completes 7-step scan + OTP validation on one order and 3-attempt Auto-RTO on another', async ({ page }) => {
    const loginPage = new LoginPage(page);
    const dashboard = new DashboardPage(page);

    // Book 2 fresh shipments via Merchant session so test is isolated
    await loginPage.goto();
    await loginPage.quickLoginAs('merchant-1');

    const bookRes1 = await page.request.post('/api/shipments', {
      data: {
        originPincode: '411001',
        destPincode: '422001',
        receiverName: 'OTP Test Receiver',
        receiverPhone: '9822011199',
        receiverAddress: '11 Panchavati, Nashik',
        paymentMode: 'PREPAID',
        codAmount: 0,
        declaredValue: 2000,
        actualWeightKg: 1.0,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      },
    });
    expect(bookRes1.status()).toBe(201);
    const ship1 = (await bookRes1.json()).shipment;

    const bookRes2 = await page.request.post('/api/shipments', {
      data: {
        originPincode: '411001',
        destPincode: '422001',
        receiverName: 'NDR RTO Receiver',
        receiverPhone: '9822011188',
        receiverAddress: '22 College Road, Nashik',
        paymentMode: 'COD',
        codAmount: 1200,
        declaredValue: 1200,
        actualWeightKg: 1.0,
        lengthCm: 20,
        widthCm: 15,
        heightCm: 10,
      },
    });
    expect(bookRes2.status()).toBe(201);
    const ship2 = (await bookRes2.json()).shipment;

    await dashboard.logout();

    // Log in as Rider Rohan Jadhav
    await loginPage.quickLoginAs('rider');
    await expect(page.getByTestId(`rider-card-${ship1.awbNumber}`)).toBeVisible();

    // Scan ship1 through 6 intermediate stages up to OUT_FOR_DELIVERY
    for (const expectedStep of ['PICKED_UP', 'ORIGIN_HUB', 'IN_TRANSIT', 'DEST_HUB', 'OUT_FOR_DELIVERY']) {
      await page.getByTestId(`rider-scan-btn-${ship1.awbNumber}`).click();
      await expect(page.getByTestId(`rider-card-${ship1.awbNumber}`)).toContainText(expectedStep);
    }

    // Wrong OTP rejected, valid OTP completes delivery
    await page.getByTestId(`rider-deliver-otp-btn-${ship1.awbNumber}`).click();
    await expect(page.getByTestId('otp-modal')).toBeVisible();
    await page.getByTestId('otp-modal-input').fill('0000');
    await page.getByTestId('otp-modal-submit').click();
    await expect(page.getByTestId('otp-modal-error')).toContainText('Invalid delivery OTP');

    await page.getByTestId('otp-modal-input').fill(ship1.deliveryOtp);
    await page.getByTestId('otp-modal-submit').click();
    await expect(page.getByTestId(`rider-card-${ship1.awbNumber}`)).toBeHidden();

    // Scan ship2 to OUT_FOR_DELIVERY then hit 3 NDR attempts -> Auto-RTO -> Complete RTO
    for (const expectedStep of ['PICKED_UP', 'ORIGIN_HUB', 'IN_TRANSIT', 'DEST_HUB', 'OUT_FOR_DELIVERY']) {
      await page.getByTestId(`rider-scan-btn-${ship2.awbNumber}`).click();
      await expect(page.getByTestId(`rider-card-${ship2.awbNumber}`)).toContainText(expectedStep);
    }

    for (let attempt = 1; attempt <= 3; attempt += 1) {
      await page.getByTestId(`rider-ndr-btn-${ship2.awbNumber}`).click();
      await expect(page.getByTestId('ndr-modal-attempt')).toHaveText(`${attempt}/3`);
      await page.getByTestId('ndr-reason-select').selectOption('CUSTOMER_UNAVAILABLE');
      await page.getByTestId('ndr-remarks-input').fill(`Gate locked attempt ${attempt}`);
      await page.getByTestId('ndr-modal-submit').click();

      if (attempt < 3) {
        await expect(page.getByTestId(`rider-ndr-btn-${ship2.awbNumber}`)).toContainText(`(${attempt}/3)`);
      }
    }

    await expect(page.getByTestId(`rider-card-${ship2.awbNumber}`)).toContainText('RTO_INITIATED');
    await page.getByTestId(`rider-rto-complete-btn-${ship2.awbNumber}`).click();
    await expect(page.getByTestId(`rider-card-${ship2.awbNumber}`)).toBeHidden();
  });
});
