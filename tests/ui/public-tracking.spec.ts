import { expect, test } from '@playwright/test';
import { TrackingPage } from '../pages/TrackingPage';

test.describe('Public AWB Tracking (No Login)', () => {
  test('displays 7-step milestones and scan timeline without exposing OTP, phone, or wallet details', async ({ page }) => {
    const tracking = new TrackingPage(page);
    await tracking.goto();

    await tracking.searchAwb('PTK2026100001');

    await expect(tracking.resultAwb).toHaveText('PTK2026100001');
    await expect(tracking.resultStatus).toHaveText('DELIVERED');

    for (const stepKey of [
      'BOOKED',
      'PICKED_UP',
      'ORIGIN_HUB',
      'IN_TRANSIT',
      'DEST_HUB',
      'OUT_FOR_DELIVERY',
      'DELIVERED',
    ]) {
      await expect(page.getByTestId(`step-${stepKey}`)).toBeVisible();
    }

    await expect(tracking.eventsContainer).toContainText('Delivered to receiver with OTP verification');

    const bodyText = await page.locator('body').innerText();
    expect(bodyText).not.toContain('4821');
    expect(bodyText).not.toContain('9822011223');
    expect(bodyText).not.toContain('50,000');

    // Also test SLA breached badge visibility on PTK2026100007
    await tracking.searchAwb('PTK2026100007');
    await expect(page.getByTestId('track-sla-badge')).toBeVisible();
  });
});
