import { AppError, InputError, StepError, notFound } from '../errors.js';
import { check } from '../core/schema.js';
import { isThisPc } from '../security/vault.js';

export const ADDRESS = '^[A-Za-z0-9.!#$%&\'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*$';
const host = { type: 'string', trim: true, minLength: 1, maxLength: 253, pattern: '^[A-Za-z0-9.-]+$', patternHint: 'must be the name of a server, for example mail.example.com.' };
const port = { type: 'integer', minimum: 1, maximum: 65535 };

export const MAIL_ACCOUNT = {
  type: 'object', required: ['name', 'from_address', 'imap_host', 'imap_port', 'imap_secure', 'smtp_host', 'smtp_port', 'smtp_secure'],
  properties: {
    name: { type: 'string', trim: true, minLength: 1, maxLength: 50 },
    from_name: { type: 'string', trim: true, maxLength: 100, pattern: '^[^\\r\\n]*$', default: '' },
    from_address: { type: 'string', trim: true, maxLength: 200, pattern: ADDRESS, patternHint: 'must be an e-mail address.' },
    imap_host: host, imap_port: port, imap_secure: { type: 'boolean' },
    smtp_host: host, smtp_port: port, smtp_secure: { type: 'boolean' },
    username: { type: 'string', minLength: 1, maxLength: 200 },
    password: { type: 'string', minLength: 4, maxLength: 500 },
  },
};

const targetOf = (account) => [...new Set([account.imap_host, account.smtp_host].map((name) => name.toLowerCase()))].sort().join(', ');
const publicView = ({ credential_id: _, ...account }) => ({ ...account, imap_secure: Boolean(account.imap_secure), smtp_secure: Boolean(account.smtp_secure) });

/** Mail accounts. User name and password are in the credential store, bound to exactly these servers. */
export class MailAccounts {
  constructor({ store, vault }) { Object.assign(this, { store, vault }); }

  list() { return this.store.mailAccounts.list().map(publicView); }

  async save(input, id) {
    const { username, password, ...account } = check(MAIL_ACCOUNT, input);
    const old = id ? this.store.mailAccounts.get(id) : null;
    if (id && !old) throw notFound('The mail account');
    const same = this.store.mailAccounts.byName(account.name);
    if (same && same.id !== id) throw new AppError(409, 'name_taken', `There already is a mail account named "${account.name}".`, 'name');
    if (!old && (!username || !password)) throw new InputError('User name and password are needed.', username ? 'password' : 'username');
    const target = targetOf(account);
    if (old && target !== targetOf(old) && (!username || !password)) throw new InputError('Enter user name and password again when a server changes.', 'password');
    const credential = await this.vault.save({ id: old?.credential_id, name: this.#credentialName(account.name, old?.credential_id), kind: 'mail', target, username, secret: password });
    const row = { ...account, imap_secure: Number(account.imap_secure), smtp_secure: Number(account.smtp_secure), credential_id: credential.id };
    try {
      return publicView(old ? this.store.mailAccounts.update(id, row) : this.store.mailAccounts.create(row));
    } catch (error) {
      if (!old) this.store.credentials.remove(credential.id);
      throw error;
    }
  }

  #credentialName(name, own) {
    for (let i = 1; ; i++) {
      const wanted = `Mail ${name}${i > 1 ? ` ${i}` : ''}`;
      const same = this.store.credentials.byName(wanted);
      if (!same || same.id === own) return wanted;
    }
  }

  remove(id) {
    const account = this.store.mailAccounts.get(id);
    if (!account) throw notFound('The mail account');
    this.store.transaction(() => {
      this.store.mailAccounts.remove(id);
      this.store.credentials.remove(account.credential_id);
    });
  }

  /** The named account, or the only one. */
  find(name) {
    const all = this.store.mailAccounts.list();
    if (!all.length) throw new StepError('No mail account is set up.', 'Add one under Sign-ins and mail.');
    if (!name && all.length === 1) return publicView(all[0]);
    const names = all.map((account) => account.name).join(', ');
    if (!name) throw new StepError('There are several mail accounts, so the step needs the name of one.', `Accounts: ${names}`);
    const account = this.store.mailAccounts.byName(name);
    if (!account) throw new StepError(`There is no mail account named "${name}".`, `Accounts: ${names}`);
    return publicView(account);
  }

  /** User name and password for the servers of the account. */
  async open(account) {
    const row = this.store.mailAccounts.get(account.id);
    if (!row) throw new StepError('The mail account was removed.');
    const credential = this.store.credentials.get(row.credential_id);
    return this.vault.open(credential.name, { kind: 'mail', target: targetOf(row) });
  }
}

/** Without encryption only a server on this PC is used. */
export const needsTls = (name) => !isThisPc(name.toLowerCase());
