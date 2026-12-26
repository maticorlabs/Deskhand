import { StepError } from '../errors.js';

export const LINKEDIN_PAGES_PER_DAY = 20;

/** Checks an address for the controlled browser and returns it as URL. */
export function webAddress(text, ownPort) {
  let url;
  const value = text.trim();
  const complete = /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[^/]*:\d+(\/|$)/.test(value);
  const scheme = /^(localhost|127\.)/i.test(value) ? 'http' : 'https';
  try { url = new URL(complete ? value : `${scheme}://${value}`); } catch { throw new StepError(`"${value}" is not a web address.`); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new StepError('Only addresses that start with http:// or https:// are opened.');
  if (url.username || url.password) throw new StepError('Addresses with a user name or password inside are not opened.');
  if (isOwnAddress(url, ownPort)) throw new StepError('Deskhand does not open its own pages in the controlled browser.');
  return url;
}

export function isOwnAddress(url, ownPort) {
  const local = /^(localhost|.*\.localhost|127(\.\d+){1,3}|0\.0\.0\.0|\[::1?\]|\[::ffff:.*\])\.?$/i.test(url.hostname);
  return local && Number(url.port || (url.protocol === 'https:' ? 443 : 80)) === ownPort;
}

/** "www." makes no difference, and a site that was approved with http may move on to https. */
export const siteKey = (origin) => origin.replace('://www.', '://');

/** Complete addresses in a text, without the punctuation of the sentence. */
function addressesIn(text) {
  const found = new Set();
  for (const [word] of text.matchAll(/[^\s"'<>()]*[^\s"'<>().,;:!?]/g)) {
    if (!/[.:]/.test(word)) continue;
    for (const scheme of /^https?:\/\//i.test(word) ? [''] : ['https://', 'http://']) try { found.add(new URL(scheme + word).href); } catch { /* not an address */ }
  }
  return found;
}

/** The sites that a job may use: approved by the person or named in the goal. */
export class KnownSites {
  #keys = new Set();

  constructor(goal = '') {
    this.goal = goal ?? '';
    this.addresses = addressesIn(this.goal);
  }

  /** The bare address of a site, or one that stands in the goal or on a page: it carries nothing that Claude has put in. */
  isGiven(url) { return (url.pathname === '/' && !url.search && !url.hash) || this.addresses.has(url.href); }

  add(origin) {
    this.#keys.add(siteKey(origin));
    if (/^http:\/\/[^:]+$/.test(origin)) this.#keys.add(siteKey(origin).replace('http:', 'https:'));
  }

  has(origin) {
    if (this.#keys.has(siteKey(origin))) return true;
    const host = new URL(origin).hostname.replace(/^www\./, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // The complete name must stand in the goal; "example.com" is not named by "partnerexample.com" or "info@example.com".
    return new RegExp(`(^|[^\\p{L}\\p{N}.@_-])(www\\.)?${host}(?![\\p{L}\\p{N}_-]|\\.[\\p{L}\\p{N}])`, 'iu').test(this.goal);
  }
}

export function isLinkedIn(address) {
  try { return /(^|\.)(linkedin\.com|lnkd\.in)\.?$/i.test(new URL(address).hostname); } catch { return false; }
}

/** LinkedIn forbids software that acts for a member. Deskhand only prepares; null means the normal rules apply. */
export function linkedInRule(address, { scheduled }) {
  if (!isLinkedIn(address)) return null;
  if (scheduled) return { level: 'refuse', category: 'linkedin', reason: 'Schedules do not work on LinkedIn.', hint: 'LinkedIn restricts accounts that are used by software without a person.' };
  return { level: 'ask', category: 'linkedin', ruleKey: null, warnings: ['LinkedIn does not allow software to copy data or act for members and can restrict accounts for it. The safest way is to do this by hand.'] };
}
