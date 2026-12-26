import { chromium } from 'playwright-core';

/** Opens the interface like start.cmd does, in a browser of its own. Any error in the page fails the test. */
export async function openPage(t, app, port, options = {}) {
  const browser = await chromium.launch({ channel: 'msedge', headless: true });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && !/Failed to load resource/.test(message.text())) errors.push(message.text()); });
  t.after(() => browser.close());
  await page.goto(`http://127.0.0.1:${port}/#code=${app.access.createCode()}`);
  await page.getByRole('heading', { level: 1, name: 'Work' }).waitFor();
  return { page, context, errors };
}
