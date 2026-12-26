import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { basename } from 'node:path';
import { StepError } from '../errors.js';
import { ADDRESS } from '../mail/accounts.js';
import { people } from '../mail/client.js';

const FILES_LIMIT = 15_000_000;
const account = { type: 'string', trim: true, minLength: 1, maxLength: 50, description: 'Name of the mail account. Not needed if there is only one.' };
const folder = { type: 'string', trim: true, minLength: 1, maxLength: 300, default: 'INBOX' };
const uid = { type: 'integer', minimum: 1, maximum: 4294967295, description: 'Number of the mail from mail_list.' };
const addresses = (description, minItems = 0) => ({ type: 'array', minItems, maxItems: 50, items: { type: 'string', trim: true, maxLength: 200, pattern: ADDRESS, patternHint: 'must be an e-mail address like name@example.com.' }, description });
const line = { type: 'string', trim: true, maxLength: 500, pattern: '^[^\\r\\n]*$', patternHint: 'must be one line.' };
const text = { type: 'string', minLength: 1, maxLength: 100_000, description: 'The mail as plain text.' };
const files = { type: 'array', maxItems: 10, items: { type: 'string', minLength: 1, maxLength: 1000 }, description: 'Files to attach.' };
const clean = (value) => value.replace(/[\r\n]+/g, ' ').trim();
const size = (bytes) => (bytes < 1000 ? `${bytes} bytes` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

function loadFiles(paths = [], ctx) {
  let total = 0;
  return paths.map((path) => {
    const full = ctx.allowedPath(path);
    let info;
    try { info = statSync(full); } catch { throw new StepError(`The file "${path}" does not exist.`); }
    if (!info.isFile()) throw new StepError(`"${path}" is not a file.`);
    total += info.size;
    if (total > FILES_LIMIT) throw new StepError('The attached files are larger than 15 MB together.');
    const content = readFileSync(full);
    return { path: full, name: basename(full), content, hash: createHash('sha256').update(content).digest('hex') };
  });
}

/** The complete mail that a step is going to send. */
async function prepare(input, ctx, reply) {
  const from = ctx.mailAccounts.find(input.account);
  const mail = { from, to: input.to ?? [], cc: input.cc ?? [], bcc: input.bcc ?? [], subject: input.subject ?? '', text: input.text, files: loadFiles(input.files, ctx) };
  if (!reply) return mail;
  const key = `mail:${from.id}|${input.folder}|${input.uid}`;
  const original = ctx.state[key] ??= await ctx.mail.read(from, { folder: input.folder, uid: input.uid, markRead: false }, ctx.signal);
  const own = from.from_address.toLowerCase();
  const seen = new Set([own]);
  const pick = (list) => list.map((entry) => entry.address ?? '').filter((address) => new RegExp(ADDRESS).test(address) && !seen.has(address.toLowerCase()) && seen.add(address.toLowerCase()));
  mail.to = pick(original.replyTo.length ? original.replyTo : original.from);
  if (input.to_all) mail.cc = pick([...original.to, ...original.cc]);
  if (!mail.to.length) throw new StepError('The mail has no address to answer to.');
  mail.subject = /^(re|aw|antw|sv|rif)\s*:/i.test(original.subject) ? clean(original.subject) : clean(`Re: ${original.subject}`);
  mail.inReplyTo = original.messageId || undefined;
  mail.references = [...original.references, original.messageId].filter(Boolean).slice(-30);
  if (input.quote) mail.text = `${input.text}\n\n${original.date ? `On ${original.date.slice(0, 16).replace('T', ' ')} UTC, ` : ''}${people(original.from)} wrote:\n${original.text.slice(0, 20_000).split('\n').map((part) => `> ${part}`).join('\n')}`;
  return mail;
}

const recipients = (mail) => [...mail.to, ...mail.cc, ...mail.bcc];

function judge(mail, title) {
  const list = recipients(mail).map((address) => address.toLowerCase()).sort();
  const facts = [mail.from.id, mail.from.from_address, mail.from.smtp_host, list, mail.subject, mail.text, mail.inReplyTo ?? null, mail.files.map(({ path, hash }) => [path, hash])];
  return {
    level: 'ask', category: 'mail', title, reason: 'A sent mail cannot be taken back.', facts,
    details: [
      { label: 'From', value: mail.from.from_address }, { label: 'To', value: mail.to.join(', ') },
      ...(mail.cc.length ? [{ label: 'Copy', value: mail.cc.join(', ') }] : []), ...(mail.bcc.length ? [{ label: 'Hidden copy', value: mail.bcc.join(', ') }] : []),
      { label: 'Subject', value: mail.subject || '(empty)' }, { label: 'Text', value: mail.text, kind: 'long' },
      ...mail.files.map((file) => ({ label: 'Attached file', value: `${file.path} (${size(file.content.length)})` })),
    ],
    warnings: mail.subject ? [] : ['The mail has no subject.'],
    ruleKey: `mail:${mail.from.id}|${mail.from.from_address}|${list.join(',')}${mail.files.length ? '|files' : ''}`,
  };
}

async function send(mail, ctx) {
  // What is sent is compared with what was approved, including the content of attached files.
  if (!ctx.grant || JSON.stringify(ctx.grant.facts) !== JSON.stringify(judge(mail, '').facts)) throw new StepError('The mail has changed since it was approved, so it was not sent.');
  const { raw } = await ctx.mail.compose(mail.from, mail);
  const { rejected } = await ctx.mail.send(mail.from, { raw, recipients: recipients(mail) }, ctx.signal);
  const notes = rejected.length ? [`Not accepted by the server: ${rejected.join(', ')}.`] : [];
  if (!ctx.mail.savesSent(mail.from)) {
    try { await ctx.mail.store(mail.from, raw, '\\Sent', ctx.signal); } catch (error) {
      if (ctx.signal.aborted) throw error;
      notes.push('The mail was sent, but no copy could be put into the folder for sent mail.');
    }
  }
  return { text: [`Sent to ${recipients(mail).filter((address) => !rejected.includes(address)).join(', ')}.`, ...notes].join(' ') };
}

export const mailTools = [
  {
    name: 'mail_list', group: 'Mail', title: 'List or search mail',
    description: 'Lists the newest mails of a folder with number, date, sender and subject. Can search by sender, subject, words in the text and date.',
    schema: { type: 'object', properties: { account, folder, unread: { type: 'boolean', default: false, description: 'Only unread mails.' }, from: line, subject: line, text: { ...line, description: 'Words in the mail.' },
      since: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', patternHint: 'must be a date like 2026-12-31.' }, limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 } } },
    sentence: (input) => (input.unread ? 'List unread mail' : 'List mail'),
    assess: () => ({ level: 'allow', category: 'read' }),
    async run(input, ctx) {
      if (input.since && Number.isNaN(Date.parse(input.since))) throw new StepError(`"${input.since}" is not a date.`);
      const filter = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== ''));
      const { total, mails } = await ctx.mail.list(ctx.mailAccounts.find(input.account), filter, ctx.signal);
      const list = mails.map((mail) => `[${mail.uid}] ${mail.date.slice(0, 16).replace('T', ' ')} | ${mail.from} | ${mail.subject || '(no subject)'}${mail.unread ? ' | unread' : ''}`);
      return { text: list.length ? `${total} mails fit${total > list.length ? `, the newest ${list.length}` : ''}:\n${list.join('\n')}` : 'No mail fits.', value: list.join('\n'), foreign: 'list of mails' };
    },
  },
  {
    name: 'mail_read', group: 'Mail', title: 'Read a mail',
    description: 'Shows one mail as text with sender, recipients, date and names of attached files. It stays unread unless "mark_read" is true.',
    schema: { type: 'object', required: ['uid'], properties: { account, folder, uid, mark_read: { type: 'boolean', default: false } } },
    sentence: (input) => `Read mail ${input.uid}`,
    assess: (input) => ({ level: 'allow', category: input.mark_read ? 'change' : 'read' }),
    async run(input, ctx) {
      const mail = await ctx.mail.read(ctx.mailAccounts.find(input.account), { folder: input.folder, uid: input.uid, markRead: input.mark_read }, ctx.signal);
      const head = [`From: ${people(mail.from)}`, `To: ${people(mail.to)}`, ...(mail.cc.length ? [`Copy: ${people(mail.cc)}`] : []), `Date: ${mail.date}`, `Subject: ${mail.subject}`,
        ...(mail.attachments.length ? [`Attached: ${mail.attachments.map((file) => `${file.name} (${size(file.size)})`).join(', ')}`] : [])];
      return { text: `${head.join('\n')}\n\n${mail.text || '(no text)'}`, value: mail.text, foreign: `mail from ${people(mail.from)}` };
    },
  },
  {
    name: 'mail_draft', group: 'Mail', title: 'Write a draft',
    description: 'Puts a mail into the folder for drafts of the account. Nothing is sent; the person can check and send it.',
    schema: { type: 'object', required: ['text'], properties: { account, to: addresses('Recipients.'), cc: addresses('Copy.'), bcc: addresses('Hidden copy.'), subject: line, text, files } },
    sentence: (input) => `Write the draft "${input.subject ?? ''}"`,
    assess: () => ({ level: 'allow', category: 'change' }),
    async run(input, ctx) {
      const mail = await prepare(input, ctx, false);
      const { raw } = await ctx.mail.compose(mail.from, mail, { draft: true });
      return { text: `The draft is in the folder "${await ctx.mail.store(mail.from, raw, '\\Drafts', ctx.signal)}".` };
    },
  },
  {
    name: 'mail_send', group: 'Mail', title: 'Send a mail',
    description: 'Sends a mail after the person has approved sender, recipients, subject, text and files.',
    schema: { type: 'object', required: ['to', 'subject', 'text'], properties: { account, to: addresses('Recipients.', 1), cc: addresses('Copy.'), bcc: addresses('Hidden copy.'), subject: line, text, files } },
    sentence: (input) => `Send mail to ${[input.to].flat().join(', ')}`,
    assess: async (input, ctx) => judge(await prepare(input, ctx, false), 'Send this mail?'),
    run: async (input, ctx) => send(await prepare(input, ctx, false), ctx),
  },
  {
    name: 'mail_reply', group: 'Mail', title: 'Answer a mail',
    description: 'Answers a mail in the same conversation after the person has approved recipients and text.',
    schema: { type: 'object', required: ['uid', 'text'], properties: { account, folder, uid, text, to_all: { type: 'boolean', default: false, description: 'Also answer to everyone who got the mail.' }, quote: { type: 'boolean', default: true, description: 'Add the original text below.' }, files } },
    sentence: (input) => `Answer mail ${input.uid}`,
    assess: async (input, ctx) => judge(await prepare(input, ctx, true), 'Send this answer?'),
    run: async (input, ctx) => send(await prepare(input, ctx, true), ctx),
  },
];
