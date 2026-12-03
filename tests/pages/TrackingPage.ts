import { expect, Locator, Page } from '@playwright/test';

export class TrackingPage {
  readonly page: Page;
  readonly awbInput: Locator;
  readonly submitBtn: Locator;
  readonly resultSection: Locator;
  readonly resultAwb: Locator;
  readonly resultStatus: Locator;
  readonly errorBanner: Locator;
  readonly eventsContainer: Locator;

  constructor(page: Page) {
    this.page = page;
    this.awbInput = page.getByTestId('track-awb-input');
    this.submitBtn = page.getByTestId('track-submit-btn');
    this.resultSection = page.getByTestId('track-result');
    this.resultAwb = page.getByTestId('track-result-awb');
    this.resultStatus = page.getByTestId('track-result-status');
    this.errorBanner = page.getByTestId('track-error');
    this.eventsContainer = page.getByTestId('track-events-table');
  }

  async goto(awb?: string) {
    await this.page.goto(awb ? `/track?awb=${encodeURIComponent(awb)}` : '/track');
  }

  async searchAwb(awb: string) {
    await this.awbInput.fill(awb);
    await this.submitBtn.click();
    await expect(this.resultSection).toBeVisible();
  }
}
