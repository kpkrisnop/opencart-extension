import { chromium } from '@playwright/test';

export type LivePage = { finalUrl: string } & ({ blocked: true } | { blocked: false; html: string });

/** Rendered DOM of a public page in headless Chromium. Read-only: no login, no clicks. Refuses shopee; reports any bot check as blocked. */
export async function openLive(url: string, { wait = 6000, headed = false } = {}): Promise<LivePage> {
  if (!/^https?:\/\//.test(url)) throw new Error('not an http(s) url: ' + url);
  if (/shopee\./.test(new URL(url).hostname)) throw new Error('refusing: shopee blocks automated tabs with a captcha. Use "Report extraction" in the popup instead.');
  const browser = await chromium.launch({ channel: 'chromium', headless: !headed });
  try {
    const page = await browser.newPage({ locale: 'th-TH' });
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForTimeout(wait);
    const finalUrl = page.url();
    const { hostname, pathname } = new URL(finalUrl);
    const blocked = /captcha|\/verify|punish|_____tmd_____|challenge/i.test(hostname + pathname) ||
      (await page.locator('text=/captcha|slide to verify|unusual traffic|are you a robot|you have been blocked|attention required|just a moment/i').count()) > 0;
    return blocked ? { finalUrl, blocked } : { finalUrl, blocked, html: await page.content() };
  } finally {
    await browser.close();
  }
}
