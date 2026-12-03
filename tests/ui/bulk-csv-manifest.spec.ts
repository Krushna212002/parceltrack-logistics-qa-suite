import path from 'path';
import { expect, test } from '@playwright/test';
import { DashboardPage } from '../pages/DashboardPage';
import { LoginPage } from '../pages/LoginPage';

test.describe('Bulk CSV Manifest Upload', () => {
  test('uploads sample CSV with 4 valid and 2 invalid rows and exposes error CSV download', async ({ page }) => {
    const loginPage = new LoginPage(page);
    const dashboard = new DashboardPage(page);

    await loginPage.goto();
    await loginPage.quickLoginAs('merchant-1');

    await dashboard.openTab('tab-merchant-bulk');

    const samplePath = path.resolve(process.cwd(), 'public', 'samples', 'bulk-manifest-sample.csv');
    await page.getByTestId('bulk-csv-input').setInputFiles(samplePath);
    await page.getByTestId('bulk-csv-upload-btn').click();

    await expect(page.getByTestId('bulk-result-box')).toBeVisible();
    await expect(page.getByTestId('bulk-total-count')).toHaveText('6');
    await expect(page.getByTestId('bulk-booked-count')).toHaveText('4');
    await expect(page.getByTestId('bulk-failed-count')).toHaveText('2');

    const errorsTable = page.getByTestId('bulk-errors-table');
    await expect(errorsTable).toContainText('999999');
    await expect(errorsTable).toContainText('not serviceable');
    await expect(errorsTable).toContainText('greater than 0');

    const [errDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('bulk-download-errors-btn').click(),
    ]);
    expect(errDownload.suggestedFilename()).toBe('parceltrack-bulk-errors.csv');
  });
});
