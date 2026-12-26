import { join } from 'node:path';
import { StepError } from '../errors.js';
import { childEnvironment } from '../platform/process.js';
import { readText, scanPage } from './page-scripts.js';

const HIDDEN_FIELDS = '[data-deskhand-hidden], input[type=password], [autocomplete^="cc-"], [autocomplete="one-time-code"]';
const NAMES = { msedge: 'Microsoft Edge', chrome: 'Google Chrome' };

export const originOf = (address) => { try { return new URL(address).origin; } catch { return 'null'; } };

/** The controlled browser: one window with its own profile, separate from the person's browser. */
export class BrowserSession {
  #context = null;
  #page = null;
  #notes = [];
  #accept = false;
  #starting = null;
  #closing = null;

  constructor({ config, settings, logger }) { Object.assign(this, { config, settings, logger }); }

  get isOpen() { return Boolean(this.#page && !this.#page.isClosed()); }
  get address() { return this.isOpen ? this.#page.url() : ''; }

  async #launch() {
    await this.#closing; // the profile folder can be used by one browser at a time
    const { chromium } = await import('playwright-core'); // large, so it is loaded with the first page
    const wanted = this.config.browser || this.settings.get('browser');
    const problems = [];
    for (const channel of [wanted, wanted === 'msedge' ? 'chrome' : 'msedge']) {
      try {
        const context = await chromium.launchPersistentContext(join(this.config.paths.browser, channel), {
          channel, headless: this.config.headless, acceptDownloads: false, chromiumSandbox: true, serviceWorkers: 'block', env: childEnvironment(),
          viewport: this.config.headless ? { width: 1200, height: 900 } : null, args: ['--no-first-run', '--no-default-browser-check'],
        });
        context.setDefaultTimeout(10000);
        context.setDefaultNavigationTimeout(30000);
        context.on('page', (page) => this.#adopt(page));
        context.on('close', () => { if (this.#context === context) { this.#context = null; this.#page = null; } });
        this.#context = context;
        const [first] = context.pages();
        if (first) this.#adopt(first);
        return;
      } catch (error) { problems.push(`${NAMES[channel]}: ${error.message.split('\n')[0]}`); }
    }
    this.logger.error(`Browser: ${problems.join(' | ')}`);
    throw new StepError('Neither Microsoft Edge nor Google Chrome could be started.', 'Install one of them, or close a browser window that Deskhand opened earlier.');
  }

  #adopt(page) {
    this.#page = page;
    page.on('dialog', async (dialog) => {
      this.#notes.push(`The page showed a message: "${dialog.message().slice(0, 500)}"${dialog.type() === 'alert' ? '' : this.#accept ? ' (confirmed, as approved)' : ' (answered with "Cancel")'}`);
      await (this.#accept || dialog.type() === 'alert' ? dialog.accept() : dialog.dismiss()).catch(() => {});
    });
    page.on('download', (download) => { this.#notes.push(`The page offered the file "${download.suggestedFilename()}". Deskhand does not download files.`); });
    page.on('close', () => { if (this.#page === page) this.#page = this.#context?.pages().findLast((other) => !other.isClosed()) ?? null; });
  }

  /** Messages of the page since the last call. */
  takeNotes() { return this.#notes.splice(0); }

  /**
   * Gives `work` the open page. When the job is stopped meanwhile, the page is closed,
   * because a click that is still waiting would otherwise happen later.
   */
  async use(signal, work, { open = false } = {}) {
    signal.throwIfAborted();
    if (!this.#context) {
      if (!open) throw new StepError('No page is open.', 'Open a page first.');
      this.#starting ??= this.#launch().finally(() => { this.#starting = null; });
      await this.#starting;
    }
    if (!this.isOpen) {
      if (!open) throw new StepError('No page is open.', 'Open a page first.');
      this.#adopt(await this.#context.newPage());
    }
    const page = this.#page;
    const stop = () => { page.close({ runBeforeUnload: false }).catch(() => {}); };
    signal.addEventListener('abort', stop, { once: true });
    try {
      signal.throwIfAborted();
      return await work(page);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (error instanceof StepError || error.judgement) throw error;
      if (/Timeout .*exceeded/i.test(error.message)) throw new StepError('The page did not react in time.', 'The page may be slow, or something covers the control.');
      if (/Target .*closed|has been closed/i.test(error.message)) throw new StepError('The page or the browser was closed.');
      if (/net::ERR_|NS_ERROR/i.test(error.message)) throw new StepError(`The page could not be loaded (${/ERR_[A-Z_]+/.exec(error.message)?.[0] ?? 'network error'}).`, 'Check the address and the internet connection.');
      if (/not attached|detached|Execution context was destroyed/i.test(error.message)) throw new StepError('The page changed during the step.', 'Run the step again.');
      throw error;
    } finally { signal.removeEventListener('abort', stop); }
  }

  /** Reads forms and buttons of all visible frames. The handles belong to exactly these documents. */
  async scan(page) {
    const result = [];
    for (const frame of page.frames()) {
      try {
        if (frame !== page.mainFrame()) {
          const holder = await frame.frameElement();
          const box = await holder.boundingBox();
          if (!box || box.width < 50 || box.height < 30) continue;
        }
        const handle = await frame.evaluateHandle(scanPage);
        const info = await handle.evaluate((found) => found.info);
        // The browser itself names the address; a page could lie about it.
        const url = frame.url();
        result.push({ ...info, url, origin: originOf(url), main: frame === page.mainFrame(), frame, element: (at) => handle.evaluateHandle((found, index) => found.elements[index], at).then((item) => item.asElement()) });
      } catch (error) {
        if (frame === page.mainFrame()) throw error;
      }
    }
    return result;
  }

  async text(page) {
    const parts = [];
    for (const frame of page.frames()) {
      if (frame !== page.mainFrame()) {
        const box = await frame.frameElement().then((holder) => holder.boundingBox()).catch(() => null);
        if (!box || box.width < 100 || box.height < 50) continue;
      }
      const text = await frame.evaluate(readText).catch(() => '');
      if (text) parts.push(text);
    }
    return parts.join('\n\n');
  }

  /** Waits until a page has loaded and is quiet, but never long. */
  async settle(page) {
    await page.waitForTimeout(150).catch(() => {}); // a press may start loading or open a window a moment later
    await page.waitForLoadState('domcontentloaded', { timeout: 20000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 2500 }).catch(() => {});
  }

  /**
   * Runs `work` while form transmissions of the page are held back.
   * Returns what the page wanted to send, or null.
   */
  async guarded(page, work) {
    let held = null;
    const context = page.context();
    const guard = (route) => {
      const request = route.request();
      if (!request.isNavigationRequest() || ['GET', 'HEAD'].includes(request.method())) return route.fallback();
      held ??= { url: request.url(), method: request.method() };
      return route.abort('aborted');
    };
    await context.route('**/*', guard);
    try {
      await work();
      if (!held) await this.settle(page);
    } finally { await context.unroute('**/*', guard).catch(() => {}); }
    return held;
  }

  /** Questions of the page ("Really delete?") are confirmed only while an approved action runs. */
  async approved(page, work) {
    this.#accept = true;
    try {
      await work();
      await this.settle(page);
    } finally { this.#accept = false; }
  }

  async picture(page) {
    return page.screenshot({ mask: page.frames().map((frame) => frame.locator(HIDDEN_FIELDS)), maskColor: '#5b6b62', timeout: 10000, animations: 'disabled' });
  }

  async failurePicture() {
    if (!this.isOpen || this.#page.url() === 'about:blank') return null;
    return this.picture(this.#page).catch(() => null);
  }

  async toFront(page) { await page.bringToFront().catch(() => {}); }

  async close() {
    const context = this.#context;
    this.#context = null; this.#page = null;
    if (context) this.#closing = context.close().catch(() => {});
    await this.#closing;
  }
}
