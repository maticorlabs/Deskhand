import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const CODE_MINUTES = 5;
const PAGE_DAYS = 30;
const hash = (text) => createHash('sha256').update(text).digest('hex');
const equal = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Who may use the interface.
 * A page gets its token in exchange for a one-time code; only hashes of page tokens are stored.
 * The bridge token is in runtime.json for "open", "stop" and the Claude desktop app. It cannot approve anything.
 */
export class Access {
  #codes = new Map();

  constructor({ store }) {
    this.store = store;
    this.bridgeToken = randomBytes(32).toString('base64url');
  }

  createCode() {
    const now = Date.now();
    for (const [code, until] of this.#codes) if (until < now) this.#codes.delete(code);
    const code = randomBytes(24).toString('base64url');
    this.#codes.set(code, now + CODE_MINUTES * 60_000);
    return code;
  }

  /** A code works once. Returns the token of the page or null. */
  exchange(code) {
    const until = this.#codes.get(code);
    this.#codes.delete(code);
    if (!until || until < Date.now()) return null;
    const token = randomBytes(32).toString('base64url');
    this.#savePages([...this.#pages(), { hash: hash(token), until: Date.now() + PAGE_DAYS * 86_400_000 }].slice(-10));
    return token;
  }

  /** "page", "bridge" or null. */
  roleOf(header) {
    const token = /^Bearer ([\w-]{20,100})$/.exec(header ?? '')?.[1];
    if (!token) return null;
    if (equal(token, this.bridgeToken)) return 'bridge';
    const own = hash(token);
    return this.#pages().some((page) => equal(page.hash, own)) ? 'page' : null;
  }

  lock(header) {
    const own = hash((header ?? '').replace(/^Bearer /, ''));
    this.#savePages(this.#pages().filter((page) => page.hash !== own));
  }

  #pages() { return this.store.settings.get('pages', []).filter((page) => page.until > Date.now()); }
  #savePages(pages) { this.store.settings.set('pages', pages); }
}
