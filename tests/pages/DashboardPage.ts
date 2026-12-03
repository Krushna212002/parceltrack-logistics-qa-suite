import { expect, Locator, Page } from '@playwright/test';

export class DashboardPage {
  readonly page: Page;
  readonly logoutBtn: Locator;
  readonly themeToggleBtn: Locator;
  readonly globalAlert: Locator;

  constructor(page: Page) {
    this.page = page;
    this.logoutBtn = page.getByTestId('logout-btn');
    this.themeToggleBtn = page.getByTestId('theme-toggle-btn');
    this.globalAlert = page.getByTestId('global-alert');
  }

  async expectUserRole(roleLabel: string) {
    await expect(this.page.getByTestId('user-profile-pill')).toContainText(roleLabel);
  }

  async logout() {
    await this.logoutBtn.click();
    await expect(this.page).toHaveURL(/\/login/);
  }

  async openTab(tabTestId: string) {
    await this.page.getByTestId(tabTestId).click();
  }

  async fillBookingForm(opts: {
    originPincode: string;
    destPincode: string;
    receiverName: string;
    receiverPhone: string;
    receiverAddress: string;
    paymentMode: 'PREPAID' | 'COD';
    codAmount?: number;
    actualWeightKg: number;
    lengthCm: number;
    widthCm: number;
    heightCm: number;
    declaredValue: number;
  }) {
    await this.page.getByTestId('book-origin-pincode').selectOption(opts.originPincode);
    await this.page.getByTestId('book-dest-pincode').selectOption(opts.destPincode);
    await this.page.getByTestId('book-receiver-name').fill(opts.receiverName);
    await this.page.getByTestId('book-receiver-phone').fill(opts.receiverPhone);
    await this.page.getByTestId('book-receiver-address').fill(opts.receiverAddress);
    await this.page.getByTestId('book-payment-mode').selectOption(opts.paymentMode);
    if (opts.paymentMode === 'COD' && opts.codAmount !== undefined) {
      await this.page.getByTestId('book-cod-amount').fill(String(opts.codAmount));
    }
    await this.page.getByTestId('book-actual-weight').fill(String(opts.actualWeightKg));
    await this.page.getByTestId('book-length').fill(String(opts.lengthCm));
    await this.page.getByTestId('book-width').fill(String(opts.widthCm));
    await this.page.getByTestId('book-height').fill(String(opts.heightCm));
    await this.page.getByTestId('book-declared-value').fill(String(opts.declaredValue));
  }

  async getWalletBalanceNumber(): Promise<number> {
    const text = await this.page.getByTestId('kpi-wallet-balance').locator('.kpi-value').innerText();
    const cleaned = text.replace(/[^0-9.]/g, '');
    return Number(cleaned);
  }
}
