import { expect, test } from '@playwright/test';
import { DashboardPage } from '../pages/DashboardPage';
import { LoginPage } from '../pages/LoginPage';

test.describe('Authentication, Role Views & Theme Persistence', () => {
  test('shows error on invalid credentials and allows password visibility toggle', async ({ page }) => {
    const loginPage = new LoginPage(page);
    await loginPage.goto();

    await expect(loginPage.passwordInput).toHaveAttribute('type', 'password');
    await loginPage.togglePasswordBtn.click();
    await expect(loginPage.passwordInput).toHaveAttribute('type', 'text');

    await loginPage.loginWithCredentials('omkar@parceltrack.in', 'WrongPass@999');
    await expect(loginPage.errorBanner).toBeVisible();
    await expect(loginPage.errorBanner).toContainText('Invalid email or password');
  });

  test('quick-switch role logins render Admin, Merchant, and Rider consoles with theme toggle persistence', async ({ page }) => {
    const loginPage = new LoginPage(page);
    const dashboard = new DashboardPage(page);

    // 1. Admin login + Dark theme persistence
    await loginPage.goto();
    await loginPage.themeToggleBtn.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    await loginPage.quickLoginAs('admin');
    await dashboard.expectUserRole('ADMIN');
    await expect(page.getByTestId('admin-view')).toBeVisible();
    await expect(page.getByTestId('status-donut-chart')).toBeVisible();
    await expect(page.getByTestId('zone-bar-chart')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // Toggle back to light theme and reload
    await dashboard.themeToggleBtn.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    await dashboard.logout();

    // 2. Merchant login
    await loginPage.quickLoginAs('merchant-1');
    await dashboard.expectUserRole('MERCHANT');
    await expect(page.getByTestId('merchant-view')).toBeVisible();
    await expect(page.getByTestId('sla-breached-badge-PTK2026100007')).toBeVisible();
    await dashboard.logout();

    // 3. Rider login
    await loginPage.quickLoginAs('rider');
    await dashboard.expectUserRole('RIDER');
    await expect(page.getByTestId('rider-view')).toBeVisible();
    await dashboard.logout();

    // 4. Protected /dashboard redirects unauthenticated visitor to /login
    await page.goto('/dashboard');
    await expect(page).toHaveURL(/\/login/);
  });
});
