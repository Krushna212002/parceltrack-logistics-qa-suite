import { expect, test } from '@playwright/test';
import { DashboardPage } from '../pages/DashboardPage';
import { LoginPage } from '../pages/LoginPage';

test.describe('Merchant Booking, Rate Preview, Label, Cancel Refund & Wallet CSV', () => {
  test('calculates volumetric rate, blocks Leh COD, books, prints label, cancels with refund, and exports CSV', async ({ page, context }) => {
    const loginPage = new LoginPage(page);
    const dashboard = new DashboardPage(page);

    await loginPage.goto();
    await loginPage.quickLoginAs('merchant-1');

    // Wait for KPI count-up animation to settle
    await page.waitForTimeout(700);
    const startingBalance = await dashboard.getWalletBalanceNumber();
    expect(startingBalance).toBeGreaterThan(1000);

    // 1. Live volumetric > actual weight preview (30x25x20 / 5000 = 3.0kg vs 1.2kg actual -> ₹649.94)
    await dashboard.fillBookingForm({
      originPincode: '411001',
      destPincode: '560001',
      receiverName: 'Kiran Deshpande',
      receiverPhone: '9822054321',
      receiverAddress: '24 Indiranagar 100ft Road, Bengaluru',
      paymentMode: 'PREPAID',
      actualWeightKg: 1.2,
      lengthCm: 30,
      widthCm: 25,
      heightCm: 20,
      declaredValue: 3500,
    });

    await page.getByTestId('book-preview-rate-btn').click();
    await expect(page.getByTestId('book-rate-preview')).toContainText('3.00 kg');
    await expect(page.getByTestId('book-rate-preview')).toContainText('649.94');

    // 2. Leh (194101) COD block check
    await page.getByTestId('book-dest-pincode').selectOption('194101');
    await page.getByTestId('book-payment-mode').selectOption('COD');
    await page.getByTestId('book-cod-amount').fill('1500');
    await page.getByTestId('book-preview-rate-btn').click();
    await expect(page.getByTestId('booking-error')).toContainText('COD is not allowed');

    // Switch back to serviceable Bengaluru PREPAID and book
    await page.getByTestId('book-dest-pincode').selectOption('560001');
    await page.getByTestId('book-payment-mode').selectOption('PREPAID');
    await page.getByTestId('book-submit-btn').click();

    await expect(page.getByTestId('booking-success')).toBeVisible();
    const successText = await page.getByTestId('booking-success').innerText();
    const awbMatch = successText.match(/PTK2026\d{6}/);
    expect(awbMatch).not.toBeNull();
    const awb = awbMatch![0];

    await page.waitForTimeout(700);
    const afterBookBalance = await dashboard.getWalletBalanceNumber();
    expect(Number((startingBalance - afterBookBalance).toFixed(2))).toBe(649.94);

    // 3. Printable AWB shipping label opens cleanly
    const [labelPage] = await Promise.all([
      context.waitForEvent('page'),
      page.getByTestId(`label-btn-${awb}`).click(),
    ]);
    await labelPage.waitForLoadState('domcontentloaded');
    await expect(labelPage.getByTestId('label-awb')).toHaveText(awb);
    await expect(labelPage.getByTestId('print-label-btn')).toBeVisible();
    await labelPage.close();

    // 4. Pre-pickup cancel via confirmation modal refunds wallet completely
    await page.getByTestId(`cancel-btn-${awb}`).click();
    await expect(page.getByTestId('cancel-confirm-modal')).toBeVisible();
    await page.getByTestId('cancel-modal-confirm').click();

    await expect(page.getByTestId(`shipment-row-${awb}`)).toContainText('CANCELLED');
    await page.waitForTimeout(700);
    const afterCancelBalance = await dashboard.getWalletBalanceNumber();
    expect(Number(afterCancelBalance.toFixed(2))).toBe(Number(startingBalance.toFixed(2)));

    // 5. Wallet Ledger tab + CSV export download
    await dashboard.openTab('tab-merchant-wallet');
    await expect(page.getByTestId('wallet-ledger-table')).toContainText('CANCEL_REFUND');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('wallet-export-csv-btn').click(),
    ]);
    expect(download.suggestedFilename()).toBe('parceltrack-wallet-ledger.csv');
  });
});
