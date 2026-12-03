import { expect, test } from '@playwright/test';
import { DashboardPage } from '../pages/DashboardPage';
import { LoginPage } from '../pages/LoginPage';

test.describe('Public Merchant Registration & Admin User Management UI', () => {
  test('merchant registers via login tab, logs in immediately, and admin creates a new rider account', async ({ page }) => {
    const loginPage = new LoginPage(page);
    const dashboard = new DashboardPage(page);

    const newMerchantEmail = `ui.merchant.${Date.now()}@sahyadricargo.in`;

    // 1. Register Merchant via /login toggle tab
    await loginPage.goto();
    await page.getByTestId('tab-register').click();
    await expect(page.getByTestId('register-form')).toBeVisible();

    await page.getByTestId('register-name').fill('Anjali Gokhale');
    await page.getByTestId('register-company').fill('Sahyadri Cargo');
    await page.getByTestId('register-city').fill('Pune');
    await page.getByTestId('register-email').fill(newMerchantEmail);
    await page.getByTestId('register-password').fill('Cargo@123');
    await page.getByTestId('register-submit').click();

    await expect(page.getByTestId('login-success')).toBeVisible();
    await expect(page.getByTestId('login-email')).toHaveValue(newMerchantEmail);

    // 2. Log in immediately with newly registered merchant
    await loginPage.passwordInput.fill('Cargo@123');
    await loginPage.submitButton.click();
    await expect(page).toHaveURL(/\/dashboard/);
    await dashboard.expectUserRole('MERCHANT');
    await page.waitForTimeout(700);
    expect(await dashboard.getWalletBalanceNumber()).toBe(10000);

    await dashboard.logout();

    // 3. Log in as Admin, open Users tab, and add a new RIDER user
    await loginPage.quickLoginAs('admin');
    await dashboard.openTab('tab-admin-users');
    await expect(page.getByTestId('admin-users-table')).toContainText(newMerchantEmail);

    const newRiderEmail = `ui.rider.${Date.now()}@parceltrack.in`;
    await page.getByTestId('admin-user-name').fill('Vikram Shinde');
    await page.getByTestId('admin-user-email').fill(newRiderEmail);
    await page.getByTestId('admin-user-password').fill('RiderNew@123');
    await page.getByTestId('admin-user-role').selectOption('RIDER');
    await page.getByTestId('admin-user-city').fill('Nashik');
    await page.getByTestId('admin-user-hub').fill('Nashik Central Hub');
    await page.getByTestId('admin-user-submit').click();

    await expect(page.getByTestId(`admin-user-row-${newRiderEmail}`)).toBeVisible();
    await dashboard.logout();

    // 4. Verify newly created Rider account can log in
    await loginPage.loginWithCredentials(newRiderEmail, 'RiderNew@123');
    await expect(page).toHaveURL(/\/dashboard/);
    await dashboard.expectUserRole('RIDER');
  });
});
