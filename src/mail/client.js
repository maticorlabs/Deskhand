import { Readable } from 'node:stream';
import { StepError } from '../errors.js';
import { needsTls } from './accounts.js';

// The mail packages are large. They are loaded with the first mail, so that Deskhand starts quickly.
const parse = async (source) => (await import('mailparser')).simpleParser(source, PARSER);
const connection = async (options) => (await import('nodemailer')).default.createTransport(options);

const SOURCE_LIMIT = 8_000_000;
const TEXT_LIMIT = 100_000;
const PARSER = { skipImageLinks: true, skipTextToHtml: true, maxHtmlLengthToParse: 2_000_000 };
/** These services put sent mail into "Sent" themselves. */
const SAVES_SENT = /(^|\.)(gmail\.com|googlemail\.com|office365\.com|outlook\.com)$/i;

function explain(error, server) {
  if (error instanceof StepError || error.judgement) return error;
  const text = `${error.code ?? ''} ${error.message ?? ''}`;
  if (error.authenticationFailed || error.code === 'EAUTH') return new StepError(`${server} did not accept user name or password.`, 'Many providers need an app password for programs. Create it in the account settings of the provider.');
  if (error.tlsFailed || /ETLS|STARTTLS|certificate|CERT_|SSL|self.signed|wrong version/i.test(text)) return new StepError(`No secure connection to ${server} is possible.`, 'Check port and encryption. Deskhand does not send passwords over open connections.');
  if (/ENOTFOUND|EDNS|EAI_AGAIN/.test(text)) return new StepError(`The server ${server} was not found.`, 'Check its name and the internet connection.');
  if (/ECONNREFUSED|ECONNRESET|ETIMEDOUT|ESOCKET|ECONNECTION|CONNECT_TIMEOUT|GREETING|timed? ?out|NoConnection|closed/i.test(text)) return new StepError(`${server} does not answer.`, 'Check name, port and internet connection.');
  if (error.code === 'EENVELOPE' || error.responseCode >= 500) return new StepError(`${server} refused the mail: ${(error.response ?? error.message).slice(0, 300)}`);
  if (error.responseStatus) return new StepError(`${server} answered: ${(error.responseText ?? error.message).slice(0, 300)}`);
  return error;
}

const person = (entry) => (entry ? (entry.name ? `${entry.name} <${entry.address}>` : entry.address ?? '') : '');
export const people = (list) => (list ?? []).map(person).filter(Boolean).join(', ');

export class MailClient {
  constructor({ accounts }) { this.accounts = accounts; }

  /** Opens a connection for reading, gives it to `work` and closes it, also when the job is stopped. */
  async #imap(account, signal, work) {
    signal.throwIfAborted();
    const { ImapFlow } = await import('imapflow');
    const { username, secret } = await this.accounts.open(account);
    signal.throwIfAborted();
    const client = new ImapFlow({
      host: account.imap_host, port: account.imap_port, secure: account.imap_secure, auth: { user: username, pass: secret }, logger: false,
      ...(!account.imap_secure && needsTls(account.imap_host) ? { doSTARTTLS: true } : {}), tls: { minVersion: 'TLSv1.2' },
      disableAutoIdle: true, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 45000, clientInfo: { name: 'Deskhand', os: false, 'os-version': false },
    });
    client.on('error', () => {}); // the running command reports the same error
    const stop = () => client.close();
    signal.addEventListener('abort', stop, { once: true });
    try {
      await client.connect();
      return await work(client);
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      throw explain(error, account.imap_host);
    } finally {
      signal.removeEventListener('abort', stop);
      await Promise.race([client.logout().catch(() => {}), new Promise((done) => setTimeout(done, 1500).unref())]);
      client.close();
    }
  }

  #folder(account, folder, signal, { write = false }, work) {
    return this.#imap(account, signal, async (client) => {
      let lock;
      try { lock = await client.getMailboxLock(folder, { readOnly: !write }); } catch (error) {
        if (!client.usable) throw error;
        const names = (await client.list()).map((box) => box.path);
        throw new StepError(`There is no mail folder "${folder}".`, `Folders: ${names.slice(0, 40).join(', ')}`);
      }
      try { return await work(client); } finally { lock.release(); }
    });
  }

  /** The newest mails that fit, newest first. */
  list(account, { folder, unread, from, subject, text, since, limit }, signal) {
    return this.#folder(account, folder, signal, {}, async (client) => {
      const query = { ...(unread ? { seen: false } : {}), ...(from ? { from } : {}), ...(subject ? { subject } : {}), ...(text ? { text } : {}), ...(since ? { since: new Date(`${since}T00:00:00Z`) } : {}) };
      const found = await client.search(Object.keys(query).length ? query : { all: true }, { uid: true }) || [];
      const wanted = found.sort((a, b) => b - a).slice(0, limit);
      const mails = [];
      if (wanted.length) {
        for await (const mail of client.fetch(wanted.join(','), { uid: true, envelope: true, flags: true, internalDate: true }, { uid: true })) {
          mails.push({ uid: mail.uid, from: people(mail.envelope?.from), to: people(mail.envelope?.to), subject: mail.envelope?.subject ?? '', date: iso(mail.envelope?.date ?? mail.internalDate), unread: !mail.flags?.has('\\Seen') });
        }
      }
      return { total: found.length, mails: mails.sort((a, b) => b.uid - a.uid) };
    });
  }

  read(account, { folder, uid, markRead }, signal) {
    return this.#folder(account, folder, signal, { write: markRead }, async (client) => {
      const mail = await client.fetchOne(String(uid), { uid: true, source: { start: 0, maxLength: SOURCE_LIMIT } }, { uid: true });
      if (!mail || !mail.source) throw new StepError(`There is no mail with the number ${uid} in "${folder}".`, 'List the mails again; it may have been moved.');
      const parsed = await parse(mail.source);
      let text = parsed.text ?? '';
      // The parser converts HTML only when it is the whole mail, not when files are attached to it.
      if (!text.trim() && parsed.html) text = (await parse(Buffer.from(`Content-Type: text/html; charset=utf-8\r\n\r\n${parsed.html}`))).text ?? '(The mail cannot be shown as text.)';
      if (markRead) await client.messageFlagsAdd(String(uid), ['\\Seen'], { uid: true });
      return {
        uid, folder, subject: parsed.subject ?? '', date: iso(parsed.date), messageId: parsed.messageId ?? '',
        references: [parsed.references ?? parsed.inReplyTo ?? []].flat().filter(Boolean),
        from: parsed.from?.value ?? [], replyTo: parsed.replyTo?.value ?? [], to: flat(parsed.to), cc: flat(parsed.cc),
        text: text.trim().slice(0, TEXT_LIMIT),
        attachments: parsed.attachments.filter((file) => !file.related).map((file) => ({ name: file.filename ?? 'without a name', size: file.size })),
      };
    });
  }

  /** Puts a finished message into a special folder of the account. */
  async store(account, raw, use, signal) {
    return this.#imap(account, signal, async (client) => {
      const names = { '\\Drafts': /^(.*[./])?(drafts?|entwürfe|brouillons|borradores|bozze|concepten)$/i, '\\Sent': /^(.*[./])?(sent|sent items|sent mail|gesendet|gesendete elemente|envoyés|enviados|inviata|verzonden)$/i };
      const boxes = await client.list();
      const box = boxes.find((entry) => entry.specialUse === use) ?? boxes.find((entry) => names[use].test(entry.path));
      if (!box) throw new StepError(`The mail account has no folder for ${use === '\\Drafts' ? 'drafts' : 'sent mail'}.`);
      const done = await client.append(box.path, raw, use === '\\Drafts' ? ['\\Draft', '\\Seen'] : ['\\Seen']);
      if (!done) throw new StepError('The mail server did not store the mail.');
      return box.path;
    });
  }

  /** The complete message as bytes. Nothing in it can make the library read files or addresses. */
  async compose(account, { to, cc = [], bcc = [], subject, text, inReplyTo, references, files = [] }, { draft = false } = {}) {
    const { default: MailComposer } = await import('nodemailer/lib/mail-composer');
    const mail = new MailComposer({
      from: { name: account.from_name, address: account.from_address }, to, cc, ...(draft ? { bcc } : {}), subject, text, inReplyTo, references,
      attachments: files.map(({ name, content }) => ({ filename: name, content })), disableFileAccess: true, disableUrlAccess: true, newline: '\r\n',
    }).compile();
    mail.keepBcc = draft;
    return { raw: await mail.build(), id: mail.messageId() };
  }

  async send(account, { raw, recipients }, signal) {
    signal.throwIfAborted();
    const { username, secret } = await this.accounts.open(account);
    const transport = await connection({
      host: account.smtp_host, port: account.smtp_port, secure: account.smtp_secure, requireTLS: !account.smtp_secure && needsTls(account.smtp_host),
      auth: { user: username, pass: secret }, tls: { minVersion: 'TLSv1.2' }, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 60000, disableFileAccess: true, disableUrlAccess: true,
    });
    signal.throwIfAborted();
    const stop = () => transport.close();
    signal.addEventListener('abort', stop, { once: true });
    let handedOver = false;
    const content = Readable.from((function* () { handedOver = true; yield raw; })());
    try {
      const result = await transport.sendMail({ envelope: { from: account.from_address, to: recipients }, raw: content });
      return { rejected: result.rejected.map((entry) => (typeof entry === 'string' ? entry : entry.address)) };
    } catch (error) {
      if (signal.aborted) throw signal.reason;
      if (handedOver && !error.responseCode) throw new StepError(`The connection to ${account.smtp_host} broke while the mail was being sent. It is not known whether it was sent.`, 'Look into the folder for sent mail or ask a recipient before you send it again.');
      throw explain(error, account.smtp_host);
    } finally {
      signal.removeEventListener('abort', stop);
      transport.close();
    }
  }

  savesSent(account) { return SAVES_SENT.test(account.smtp_host); }

  /** Signs in to both servers without reading or sending anything. */
  async test(account, signal) {
    await this.#imap(account, signal, async () => {});
    const { username, secret } = await this.accounts.open(account);
    const transport = await connection({
      host: account.smtp_host, port: account.smtp_port, secure: account.smtp_secure, requireTLS: !account.smtp_secure && needsTls(account.smtp_host),
      auth: { user: username, pass: secret }, tls: { minVersion: 'TLSv1.2' }, connectionTimeout: 15000, greetingTimeout: 10000, socketTimeout: 20000,
    });
    try { await transport.verify(); } catch (error) { throw explain(error, account.smtp_host); } finally { transport.close(); }
  }
}

const flat = (value) => [value ?? []].flat().flatMap((entry) => entry.value ?? []);
function iso(date) {
  const value = date ? new Date(date) : null;
  return value && !Number.isNaN(value.getTime()) ? value.toISOString() : '';
}
