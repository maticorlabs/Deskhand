import { randomInt } from 'node:crypto';
import { AppError, InputError, StepError, notFound } from '../errors.js';

export const isThisPc = (host) => ['localhost', '127.0.0.1', '[::1]'].includes(host) || host.endsWith('.localhost');

/** "https://Shop.example/login?x" becomes "https://shop.example". Plain http only on this PC. */
export function siteOrigin(address) {
  let url;
  try { url = new URL(address.includes('://') ? address : `https://${address}`); }
  catch { throw new InputError('The web address is not valid.', 'target'); }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isThisPc(url.hostname))) {
    throw new InputError('Credentials are only stored for addresses that start with https://.', 'target');
  }
  if (url.username || url.password) throw new InputError('Leave user name and password out of the web address.', 'target');
  return url.origin;
}

const CLASSES = ['abcdefghijkmnopqrstuvwxyz', 'ABCDEFGHJKLMNPQRSTUVWXYZ', '23456789', '!#%+-_=?'];

export function generatePassword(length = 20) {
  const all = CLASSES.join('');
  const chars = CLASSES.map((set) => set[randomInt(set.length)]);
  while (chars.length < length) chars.push(all[randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

/** Stores credentials encrypted by Windows for the current user. */
export class Vault {
  constructor({ store, helper, redactor }) {
    Object.assign(this, { store, helper, redactor });
  }

  async protect(text) { return (await this.helper.call('protect', { text })).data; }

  async reveal(data) {
    try { return (await this.helper.call('unprotect', { data })).text; }
    catch (error) {
      if (error instanceof StepError && error.code === 'unprotect') {
        throw new StepError('Windows cannot decrypt this entry.', 'It was stored by another Windows user or on another PC. Enter it again.');
      }
      throw error;
    }
  }

  list() { return this.store.credentials.list().map(publicView); }

  async save({ id, name, kind, target, username, secret }) {
    const cleanTarget = kind === 'site' ? siteOrigin(target) : target.trim().toLowerCase();
    if (secret !== undefined && secret.length < 4) throw new InputError('The password needs at least 4 characters.', 'secret');
    const old = id ? this.store.credentials.get(id) : null;
    if (id && !old) throw notFound('The credential');
    const same = this.store.credentials.byName(name);
    if (same && same.id !== id) throw new AppError(409, 'name_taken', `There already is a credential named "${name}".`, 'name');
    if (old && old.target !== cleanTarget && (secret === undefined || username === undefined)) {
      // Otherwise a changed address would send the old password somewhere else.
      throw new InputError('Enter user name and password again when the address changes.', 'target');
    }
    if (!old && (username === undefined || secret === undefined)) throw new InputError('User name and password are needed.', 'secret');
    if (secret !== undefined) this.redactor.add(`password of ${name}`, secret);
    const row = {
      name, kind, target: cleanTarget,
      username_enc: username === undefined ? old.username_enc : await this.protect(username),
      secret_enc: secret === undefined ? old.secret_enc : await this.protect(secret),
    };
    return publicView(old ? this.store.credentials.update(id, row) : this.store.credentials.create(row));
  }

  remove(id) {
    if (!this.store.credentials.get(id)) throw notFound('The credential');
    if (this.store.mailAccounts.list().some((account) => account.credential_id === id)) {
      throw new AppError(409, 'in_use', 'A mail account uses this credential. Remove the mail account first.');
    }
    this.store.credentials.remove(id);
  }

  find(name) {
    const row = this.store.credentials.byName(name);
    if (!row) throw new StepError(`There is no credential named "${name}".`, 'Add it under Sign-ins and mail.');
    return publicView(row);
  }

  /** Clear text for use right now, and only for the place the credential belongs to. */
  async open(name, { kind, target }) {
    const row = this.store.credentials.byName(name);
    if (!row) throw new StepError(`There is no credential named "${name}".`, 'Add it under Sign-ins and mail.');
    if (row.kind !== kind || row.target !== target) {
      throw new StepError(`The credential "${name}" belongs to ${row.target} and is not used for ${target}.`);
    }
    const username = await this.reveal(row.username_enc);
    const secret = await this.reveal(row.secret_enc);
    this.redactor.add(`password of ${row.name}`, secret);
    this.store.credentials.touch(row.id);
    return { username, secret };
  }
}

const publicView = ({ id, name, kind, target, created_at, updated_at, last_used_at }) =>
  ({ id, name, kind, target, created_at, updated_at, last_used_at });
