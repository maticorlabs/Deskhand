import { get, post, put, remove } from '../api.js';
import { busy, button, checkbox, field, h, input, replace } from '../dom.js';
import { confirm, dialog, load, notice, showError, when } from '../parts.js';

const value = (box) => box.querySelector('input').value;

function credentialEditor(credential) {
  return dialog(credential ? 'Change credential' : 'New credential', (close) => {
    const fields = {
      name: field('Name', input({ value: credential?.name ?? '', maxlength: 60 }), 'Playbooks and Claude use only this name.'),
      target: field('Web address of the site', input({ value: credential?.target ?? '', inputmode: 'url', maxlength: 2000 }), 'Deskhand enters user name and password only at exactly this address, for example https://portal.example.com.'),
      username: field('User name', input({ maxlength: 200 }), credential ? 'Leave empty to keep it.' : null),
      secret: field('Password', input({ type: 'password', maxlength: 500, autocomplete: 'new-password' }), credential ? 'Leave empty to keep it.' : 'It is encrypted by Windows for your user and is never shown again.'),
    };
    const problem = h('div');
    const save = async (event) => {
      event.preventDefault();
      const body = Object.fromEntries(Object.entries(fields).map(([key, box]) => [key, value(box)]).filter(([key, text]) => text || !credential || ['name', 'target'].includes(key)));
      try { close(await (credential ? put(`/credentials/${credential.id}`, body) : post('/credentials', body))); } catch (error) { showError(error, fields, problem); }
    };
    return h('form', { onsubmit: save }, Object.values(fields), problem, h('div', { class: 'row end' }, button('Cancel', () => close()), h('button', { type: 'submit', class: 'main' }, 'Save')));
  });
}

/** Usual names and ports. The person can change everything. */
function guess(address) {
  const domain = address.split('@')[1]?.toLowerCase();
  if (!domain) return null;
  if (/^(gmail|googlemail)\.com$/.test(domain)) return { imap_host: 'imap.gmail.com', smtp_host: 'smtp.gmail.com', note: 'Google needs an app password for this. Create it in your Google account under Security.' };
  if (/^(outlook|hotmail|live|msn)\./.test(domain)) return { note: 'Microsoft does not accept a password from mail programs for these accounts any more. This kind of sign-in is not supported by Deskhand.' };
  return { imap_host: `imap.${domain}`, smtp_host: `smtp.${domain}`, note: 'These are the usual names. Your provider lists the exact ones under "IMAP and SMTP".' };
}

function mailEditor(account) {
  return dialog(account ? 'Change mail account' : 'New mail account', (close) => {
    const text = (label, key, props, help) => field(label, input({ value: account?.[key] ?? '', ...props }), help);
    const fields = {
      name: text('Name', 'name', { maxlength: 50 }, 'For example "Office".'), from_address: text('E-mail address', 'from_address', { type: 'email', maxlength: 200 }), from_name: text('Name of the sender', 'from_name', { maxlength: 100 }, 'Shown to the people who get your mail.'),
      username: field('User name', input({ maxlength: 200 }), account ? 'Leave empty to keep it.' : 'Often the e-mail address.'), password: field('Password', input({ type: 'password', maxlength: 500, autocomplete: 'new-password' }), account ? 'Leave empty to keep it.' : 'Encrypted by Windows for your user, never shown again.'),
      imap_host: text('Server for reading (IMAP)', 'imap_host', { maxlength: 253 }), imap_port: field('Port', input({ value: account?.imap_port ?? 993, inputmode: 'numeric' })), smtp_host: text('Server for sending (SMTP)', 'smtp_host', { maxlength: 253 }), smtp_port: field('Port', input({ value: account?.smtp_port ?? 465, inputmode: 'numeric' })),
    };
    const imapTls = checkbox('Encrypted from the start (usual with port 993)', account?.imap_secure ?? true); const smtpTls = checkbox('Encrypted from the start (usual with port 465, not with 587)', account?.smtp_secure ?? true);
    const hint = h('p', { class: 'quiet small', role: 'status' }); const problem = h('div');
    fields.from_address.querySelector('input').addEventListener('change', () => {
      const found = guess(value(fields.from_address));
      hint.textContent = found?.note ?? '';
      if (!account && found?.imap_host) for (const key of ['imap_host', 'smtp_host']) if (!value(fields[key])) fields[key].querySelector('input').value = found[key];
      if (!account && !value(fields.username)) fields.username.querySelector('input').value = value(fields.from_address);
    });
    fields.smtp_port.querySelector('input').addEventListener('change', () => { if (value(fields.smtp_port) === '587') smtpTls.box.checked = false; });
    const save = async (event) => {
      event.preventDefault();
      const body = { imap_secure: imapTls.box.checked, smtp_secure: smtpTls.box.checked };
      for (const [key, box] of Object.entries(fields)) { const entered = value(box).trim(); if (key.endsWith('_port')) body[key] = Number(entered); else if (entered || !['username', 'password'].includes(key)) body[key] = key === 'password' ? value(box) : entered; }
      try { close(await (account ? put(`/mail-accounts/${account.id}`, body) : post('/mail-accounts', body))); } catch (error) { showError(error, fields, problem); }
    };
    return h('form', { onsubmit: save }, h('div', { class: 'two' }, fields.name, fields.from_address, fields.from_name, fields.username, fields.password), hint, h('div', { class: 'two' }, fields.imap_host, fields.imap_port), imapTls.element, h('div', { class: 'two' }, fields.smtp_host, fields.smtp_port), smtpTls.element, problem,
      h('div', { class: 'row end' }, button('Cancel', () => close()), h('button', { type: 'submit', class: 'main' }, 'Save')));
  });
}

export function signInsPage(main) {
  const sites = h('section', { class: 'sheet' }); const mails = h('section', { class: 'sheet' });
  replace(main, sites, mails);
  const drop = async (path, title, text, area, draw) => { if (await confirm(title, text, 'Delete')) try { await remove(path); draw(); } catch (error) { area.append(notice(error.message, true)); } };
  const drawSites = () => load(sites, async () => {
    const { credentials } = await get('/credentials');
    const edit = async (credential) => { if (await credentialEditor(credential)) drawSites(); };
    return [h('div', { class: 'row apart' }, h('h2', {}, 'Sign-ins for sites'), button('New credential', () => edit(), 'main')), h('p', { class: 'quiet' }, 'Windows encrypts user names and passwords for your user. Claude never sees them, and Deskhand enters them only at their own address.'),
      credentials.length ? h('ul', { class: 'list' }, credentials.map((item) => h('li', {}, h('div', { class: 'row apart' }, h('h3', { class: 'grow' }, item.name), button('Edit', () => edit(item), 'small'), button('Delete', () => drop(`/credentials/${item.id}`, 'Delete this credential?', `User name and password of "${item.name}" are removed for good. If Deskhand made the password, nobody else knows it.`, sites, drawSites), 'small danger')),
        h('p', { class: 'quiet small' }, `${item.target}, ${item.last_used_at ? `last used ${when(item.last_used_at)}` : 'not used yet'}`)))) : h('p', {}, 'No credential is stored.')];
  });
  const drawMails = () => load(mails, async () => {
    const { accounts } = await get('/mail-accounts');
    const edit = async (account) => { if (await mailEditor(account)) drawMails(); };
    return [h('div', { class: 'row apart' }, h('h2', {}, 'Mail accounts'), button('New mail account', () => edit(), 'main')), accounts.length ? h('ul', { class: 'list' }, accounts.map((item) => {
      const answer = h('div');
      const test = (event) => busy(event.target, async () => { replace(answer, h('p', { class: 'quiet', role: 'status' }, 'Signing in to both servers')); await post(`/mail-accounts/${item.id}/test`); replace(answer, notice('Both servers accept the sign-in.')); }, (error) => replace(answer, notice(error.message, true)));
      return h('li', {}, h('div', { class: 'row apart' }, h('h3', { class: 'grow' }, item.name), button('Test connection', test, 'small'), button('Edit', () => edit(item), 'small'), button('Delete', () => drop(`/mail-accounts/${item.id}`, 'Delete this mail account?', `"${item.name}" is removed from Deskhand. Your mails stay at the provider.`, mails, drawMails), 'small danger')), h('p', { class: 'quiet small' }, `${item.from_address}, ${item.imap_host}, ${item.smtp_host}`), answer);
    })) : h('p', {}, 'No mail account is set up. With one, Deskhand can list, read, draft and, after your approval, send mail.')];
  });
  drawSites(); drawMails();
}
