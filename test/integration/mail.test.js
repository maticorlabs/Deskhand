import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { simpleParser } from 'mailparser';
import { testApp } from '../support/app.js';
import { mailServers } from '../support/mail-servers.js';

const mail = (from, subject, text, more = '') => `From: ${from}\r\nTo: info@example.test, Second <second@example.test>\r\nCc: third@example.test\r\nSubject: ${subject}\r\nDate: Mon, 05 Jan 2026 10:00:00 +0000\r\nMessage-ID: <${subject.length}-a@customer.test>\r\n${more}Content-Type: text/plain; charset=utf-8\r\n\r\n${text}\r\n`;

test('mail against servers on this PC', async (t) => {
  const app = await testApp(t);
  const servers = await mailServers(t);
  assert.match((await app.one('mail_list', {})).error, /No mail account/);
  await assert.rejects(app.mailAccounts.save({ ...servers.account, password: undefined }), /needed/);
  const account = await app.mailAccounts.save(servers.account);
  assert.ok(!JSON.stringify(app.mailAccounts.list()).includes(servers.pass));
  servers.add('INBOX', mail('Ada Test <ada@customer.test>', 'Offer', 'Please send an offer for 20 chairs.'));
  servers.add('INBOX', mail('Bob <bob@customer.test>', 'Invoice question', 'Where is it?', 'References: <first@customer.test>\r\nReply-To: billing@customer.test\r\n'), ['\\Seen']);
  servers.add('INBOX', 'From: x@customer.test\r\nTo: info@example.test\r\nSubject: =?utf-8?q?Gr=C3=BC=C3=9Fe?=\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/html; charset=utf-8\r\n\r\n<p>Hello <b>you</b></p><script>bad()</script>\r\n--b\r\nContent-Type: application/pdf; name=plan.pdf\r\nContent-Disposition: attachment; filename=plan.pdf\r\n\r\nPDFDATA\r\n--b--\r\n');

  await t.test('lists, searches and reads without marking as read', async () => {
    const list = await app.one('mail_list', { unread: true });
    assert.equal(list.state, 'done', list.error);
    assert.match(list.output, /2 mails fit:\n\[103\].*Grüße \| unread\n\[101\] 2026-01-05 10:00 \| Ada Test <ada@customer\.test> \| Offer \| unread/);
    assert.match((await app.one('mail_list', { from: 'bob' })).output, /1 mails fit:\n\[102\]/);
    const read = await app.one('mail_read', { uid: 101 });
    assert.match(read.output, /20 chairs/);
    assert.ok(!servers.boxes.INBOX[0].flags.has('\\Seen'));
    await app.one('mail_read', { uid: 101, mark_read: true });
    assert.ok(servers.boxes.INBOX[0].flags.has('\\Seen'));
    const html = (await app.one('mail_read', { uid: 103 })).output;
    assert.match(html, /Attached: plan\.pdf \(7 bytes\)[^]*Hello you/);
    assert.ok(!html.includes('bad()'));
    assert.match((await app.one('mail_read', { uid: 999 })).error, /no mail with the number/);
    assert.match((await app.one('mail_list', { folder: 'Nope' })).error, /no mail folder "Nope"/);
  });

  await t.test('sends exactly what was approved, and nothing without approval', async () => {
    const before = servers.connections();
    const input = { to: ['ada@customer.test'], bcc: ['boss@example.test'], subject: 'Offer for 20 chairs – ü', text: 'Dear Ada,\n.\nour offer\n..end', files: ['offer.txt'] };
    writeFileSync(join(app.config.paths.files, 'offer.txt'), 'price list');
    const denied = await app.one('mail_send', input, false);
    assert.equal(denied.state, 'denied');
    assert.equal(servers.connections(), before, 'no connection for sending');
    const sent = await app.one('mail_send', input, true);
    assert.equal(sent.state, 'done', sent.error);
    const details = Object.fromEntries(sent.questions[0].details.map(({ label, value }) => [label, value]));
    assert.deepEqual([details.From, details.To, details['Hidden copy'], details.Subject, details.Text], ['info@example.test', 'ada@customer.test', 'boss@example.test', input.subject, input.text]);
    const [arrived] = servers.sent;
    assert.deepEqual([arrived.from, arrived.to], ['info@example.test', ['ada@customer.test', 'boss@example.test']]);
    const parsed = await simpleParser(arrived.raw);
    assert.equal(parsed.subject, input.subject);
    assert.equal(parsed.text.trim().replace(/\r/g, ''), input.text);
    assert.equal(parsed.attachments[0].content.toString(), 'price list');
    assert.ok(!arrived.raw.includes('boss@example.test'), 'the hidden copy stays hidden');
    assert.equal(servers.boxes.Sent.length, 1);
  });

  await t.test('a file changed after the question must be approved again', async () => {
    const count = servers.sent.length;
    const step = await app.one('mail_send', { to: ['ada@customer.test'], subject: 'x', text: 'y', files: ['offer.txt'] }, (question) => {
      if (question.warnings.length) return { approve: false };
      writeFileSync(join(app.config.paths.files, 'offer.txt'), 'something else');
      return { approve: true };
    });
    assert.equal(step.state, 'denied');
    assert.equal(servers.sent.length, count);
    assert.match((await app.one('mail_send', { to: ['ada@customer.test'], subject: 'x', text: 'y', files: ['C:\\Windows\\win.ini'] })).error, /outside the allowed folders/);
  });

  await t.test('answers in the same conversation', async () => {
    const step = await app.one('mail_reply', { uid: 102, text: 'It is on its way.', to_all: true }, true);
    assert.equal(step.state, 'done', step.error);
    const arrived = servers.sent.at(-1); const parsed = await simpleParser(arrived.raw);
    assert.deepEqual(arrived.to, ['billing@customer.test', 'second@example.test', 'third@example.test']);
    assert.equal(parsed.subject, 'Re: Invoice question');
    assert.equal(parsed.inReplyTo, '<16-a@customer.test>');
    assert.deepEqual(parsed.references, ['<first@customer.test>', '<16-a@customer.test>']);
    assert.match(parsed.text, /It is on its way\.[^]*> Where is it\?/);
  });

  await t.test('drafts, refused input and server errors', async () => {
    assert.match((await app.one('mail_draft', { to: ['ada@customer.test'], bcc: ['boss@example.test'], subject: 'Later', text: 'Draft' })).output, /"Drafts"/);
    assert.ok(servers.boxes.Drafts[0].flags.has('\\Draft'));
    assert.match(servers.boxes.Drafts[0].raw.toString(), /Bcc: boss@example\.test/i);
    for (const wrong of [{ to: ['not an address'] }, { to: ['a@example.test\r\nBcc: b@example.test'] }, { to: [] }, { subject: 'x\r\nBcc: b@example.test' }]) {
      assert.equal((await app.one('mail_send', { to: ['a@example.test'], subject: 's', text: 't', ...wrong })).state, 'failed', JSON.stringify(wrong));
    }
    servers.refused.add('gone@customer.test');
    assert.match((await app.one('mail_send', { to: ['gone@customer.test'], subject: 's', text: 't' }, true)).error, /refused the mail.*no such mailbox/);
    servers.state.breakAfterMail = true;
    const broken = await app.one('mail_send', { to: ['ada@customer.test'], subject: 'once', text: 't' }, true);
    servers.state.breakAfterMail = false;
    assert.match(broken.error, /not known whether it was sent/);
    assert.equal(servers.sent.filter((entry) => entry.raw.includes('Subject: once')).length, 1);
    servers.state.sentFolder = false;
    assert.match((await app.one('mail_send', { to: ['ada@customer.test'], subject: 's', text: 't' }, true)).output, /was sent, but no copy/);
  });

  await t.test('a rule allows the same recipients in playbooks only', async () => {
    const input = { to: ['weekly@example.test'], subject: 's', text: 't' };
    await app.one('mail_send', input, () => ({ approve: true, always: true }));
    assert.equal((await app.one('mail_send', { ...input, text: 'other text' })).state, 'done');
    assert.equal((await app.one('mail_send', { ...input, cc: ['else@example.test'] }, false)).state, 'denied');
  });

  await t.test('account: test, wrong password, changed server, removal', async () => {
    const { signal } = new AbortController();
    await app.mail.test(account, signal);
    await app.mailAccounts.save({ ...servers.account, password: 'wrong-pass' }, account.id);
    await assert.rejects(app.mail.test(account, signal), /did not accept user name or password/);
    await assert.rejects(app.mailAccounts.save({ ...servers.account, smtp_host: 'mail.elsewhere.test', username: undefined, password: undefined }, account.id), /again when a server changes/);
    await app.mailAccounts.save({ ...servers.account, imap_host: 'localhost' }, account.id);
    await app.mail.test(app.mailAccounts.find(), signal);
    app.mailAccounts.remove(account.id);
    assert.deepEqual([app.mailAccounts.list().length, app.vault.list().length], [0, 0]);
  });
});

test('a server that does not encrypt gets no password', async (t) => {
  const app = await testApp(t);
  // 127.0.0.2 is this PC as well, but Deskhand treats only the usual names as local.
  const servers = await mailServers(t, { host: '127.0.0.2' });
  await app.mailAccounts.save(servers.account);
  assert.match((await app.one('mail_list', {})).error, /No secure connection/);
  assert.match((await app.one('mail_send', { to: ['a@example.test'], subject: 's', text: 't' }, true)).error, /No secure connection/);
  assert.ok(servers.commands.length > 0);
  assert.ok(!servers.commands.some((line) => /LOGIN|AUTH/i.test(line)), servers.commands.join('\n'));
});
