import { expect, Locator, Page } from '@playwright/test';

export class LoginPage {
  readonly page: Page;
  readonly emailInput: Locator;
  readonly passwordInput: Locator;
  readonly submitButton: Locator;
  readonly errorBanner: Locator;
  readonly themeToggleBtn: Locator;
  readonly togglePasswordBtn: Locator;

  constructor(page: Page) {
    this.page = page;
    this.emailInput = page.getByTestId('login-email');
    this.passwordInput = page.getByTestId('login-password');
    this.submitButton = page.getByTestId('login-submit');
    this.errorBanner = page.getByTestId('login-error');
    this.themeToggleBtn = page.getByTestId('theme-toggle-btn');
    this.togglePasswordBtn = page.getByTestId('toggle-password-btn');
  }

  async goto() {
    await this.page.goto('/login');
  }

  async loginWithCredentials(email: string, password: string) {
    await this.emailInput.fill(email);
    await this.passwordInput.fill(password);
    await this.submitButton.click();
  }

  async quickLoginAs(role: 'admin' | 'merchant-1' | 'merchant-2' | 'rider') {
    await this.page.getByTestId(`quickfill-${role}`).click();
    await this.submitButton.click();
    await expect(this.page).toHaveURL(/\/dashboard/);
  }
}
