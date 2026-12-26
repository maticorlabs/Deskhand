import { createServer } from 'node:net';
import { simpleParser } from 'mailparser';

const listen = async (t, host, handler) => {
  const sockets = new Set();
  const server = createServer((socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.on('error', () => {}); handler(socket); });
  await new Promise((done) => server.listen(0, host, done));
  t.after(() => { for (const socket of sockets) socket.destroy(); server.close(); });
  return server.address().port;
};

/** Gives complete lines; `need(n)` takes the next n bytes instead. */
function lines(socket, onLine) {
  let buffer = Buffer.alloc(0); let waiting = null; let busy = Promise.resolve();
  const pump = () => {
    for (;;) {
      if (waiting) {
        if (buffer.length < waiting.size) return;
        const part = buffer.subarray(0, waiting.size); buffer = buffer.subarray(waiting.size);
        const { done } = waiting; waiting = null; done(part);
        return void setImmediate(pump);
      }
      const at = buffer.indexOf('\r\n');
      if (at < 0) return;
      const line = buffer.subarray(0, at).toString('utf8'); buffer = buffer.subarray(at + 2);
      busy = busy.then(() => onLine(line, (size) => new Promise((done) => { waiting = { size, done }; pump(); })));
      return void busy.then(() => setImmediate(pump));
    }
  };
  socket.on('data', (chunk) => { buffer = Buffer.concat([buffer, chunk]); if (waiting) pump(); else busy.then(pump); });
}

/** SMTP and IMAP on this PC, as far as the program needs them. `sent` holds what arrived for sending. */
export async function mailServers(t, { user = 'info@example.test', pass = 'mail-pass-4711', host = '127.0.0.1' } = {}) {
  const commands = [];
  const sent = []; const refused = new Set(); let connections = 0;
  const boxes = { INBOX: [], Drafts: [], Sent: [] };
  const state = { sentFolder: true, breakAfterMail: false };
  const add = (box, raw, flags = []) => boxes[box].push({ uid: boxes[box].length + 101, raw: Buffer.from(raw), flags: new Set(flags) });

  const smtpPort = await listen(t, host, (socket) => {
    connections++;
    const say = (text) => socket.write(`${text}\r\n`);
    let mail = null; let data = null; let signedIn = false;
    say('220 stand-in ESMTP');
    lines(socket, (line) => {
      if (data) {
        if (line !== '.') { data.push(line.startsWith('..') ? line.slice(1) : line); return; }
        sent.push({ ...mail, raw: data.join('\r\n') }); data = null; mail = null;
        if (state.breakAfterMail) socket.destroy(); else say('250 stored');
        return;
      }
      commands.push(line);
      const word = line.split(' ')[0].toUpperCase();
      if (word === 'EHLO') { say('250-stand-in'); say('250 AUTH PLAIN'); }
      else if (word === 'AUTH') {
        const [, name, secret] = Buffer.from(line.split(' ')[2] ?? '', 'base64').toString().split('\0');
        signedIn = name === user && secret === pass; say(signedIn ? '235 ok' : '535 wrong user name or password');
      } else if (word === 'MAIL') { if (!signedIn) return say('530 sign in first'); mail = { from: /<(.*?)>/.exec(line)[1], to: [] }; say('250 ok'); }
      else if (word === 'RCPT') { const to = /<(.*?)>/.exec(line)[1]; if (refused.has(to)) return say('550 no such mailbox'); mail.to.push(to); say('250 ok'); }
      else if (word === 'DATA') { data = []; say('354 go on'); }
      else if (word === 'QUIT') { say('221 bye'); socket.end(); }
      else say(/^(NOOP|RSET|HELO)$/.test(word) ? '250 ok' : '502 unknown command');
      return undefined;
    });
  });

  const quote = (text) => (text ? `"${String(text).replace(/[\\"]/g, '\\$&')}"` : 'NIL');
  const people = (field) => {
    const list = [field ?? []].flat().flatMap((entry) => entry.value);
    return list.length ? `(${list.map(({ name, address }) => `(${quote(name)} NIL ${quote(address.split('@')[0])} ${quote(address.split('@')[1])})`).join('')})` : 'NIL';
  };
  const imapPort = await listen(t, host, (socket) => {
    const say = (text) => socket.write(`${text}\r\n`);
    let box = null; let readOnly = false;
    say('* OK stand-in');
    lines(socket, async (line, need) => {
      commands.push(line);
      const [tag, first, ...more] = line.split(' ');
      let command = (first ?? '').toUpperCase(); let rest = more.join(' ');
      if (command === 'UID') { command = `UID ${more[0].toUpperCase()}`; rest = more.slice(1).join(' '); }
      const ok = (text = 'done') => say(`${tag} OK ${text}`);
      const plain = (text) => text.replace(/^"|"$/g, '');
      const chosen = (set) => boxes[box].filter((mail) => set.split(',').some((part) => { const [from, to = from] = part.split(':').map((value) => (value === '*' ? Infinity : Number(value))); return mail.uid >= from && mail.uid <= to; }));
      if (command === 'CAPABILITY') { say('* CAPABILITY IMAP4rev1 SPECIAL-USE UIDPLUS'); return ok(); }
      if (command === 'LOGIN') { const [name, secret] = rest.split(' ').map(plain); return name === user && secret === pass ? ok('[CAPABILITY IMAP4rev1 SPECIAL-USE UIDPLUS] welcome') : say(`${tag} NO [AUTHENTICATIONFAILED] wrong`); }
      if (command === 'LIST' || command === 'LSUB') {
        if (rest === '"" ""') say(`* ${command} (\\Noselect) "/" ""`);
        else for (const name of Object.keys(boxes)) if (name !== 'Sent' || state.sentFolder) say(`* ${command} (\\HasNoChildren${name === 'INBOX' ? '' : ` \\${name}`}) "/" ${name}`);
        return ok();
      }
      if (command === 'SELECT' || command === 'EXAMINE') {
        const name = plain(rest.split(' (')[0]);
        if (!boxes[name]) return say(`${tag} NO [NONEXISTENT] no such folder`);
        box = name; readOnly = command === 'EXAMINE';
        say(`* ${boxes[box].length} EXISTS`); say('* FLAGS (\\Seen \\Draft)'); say('* OK [PERMANENTFLAGS (\\Seen \\Draft)] ok'); say('* OK [UIDVALIDITY 1] ok'); say(`* OK [UIDNEXT ${boxes[box].length + 101}] ok`);
        return ok(readOnly ? '[READ-ONLY] ok' : '[READ-WRITE] ok');
      }
      if (command === 'UID SEARCH') {
        const upper = rest.toUpperCase(); const word = (key) => new RegExp(`${key} "?([^" ]+)"?`).exec(rest)?.[1]?.toLowerCase();
        const fits = (mail) => (!upper.includes('UNSEEN') || !mail.flags.has('\\Seen')) && ['FROM', 'SUBJECT', 'TEXT'].every((key) => !word(key) || mail.raw.toString().toLowerCase().includes(word(key)));
        say(`* SEARCH ${boxes[box].filter(fits).map((mail) => mail.uid).join(' ')}`.trim()); return ok();
      }
      if (command === 'UID FETCH') {
        for (const mail of chosen(rest.split(' ')[0])) {
          const parts = [`UID ${mail.uid}`, `FLAGS (${[...mail.flags].join(' ')})`];
          if (/ENVELOPE/i.test(rest)) {
            const { headers, ...parsed } = await simpleParser(mail.raw); const from = people(parsed.from);
            parts.push(`ENVELOPE (${quote(parsed.date?.toUTCString())} ${quote(parsed.subject)} ${from} ${from} ${from} ${people(parsed.to)} ${people(parsed.cc)} NIL ${quote(parsed.inReplyTo)} ${quote(parsed.messageId)})`);
          }
          const seq = boxes[box].indexOf(mail) + 1;
          if (/BODY(\.PEEK)?\[\]/i.test(rest)) {
            if (!/PEEK/i.test(rest) && !readOnly) mail.flags.add('\\Seen');
            socket.write(`* ${seq} FETCH (${parts.join(' ')} BODY[]${/<0\./.test(rest) ? '<0>' : ''} {${mail.raw.length}}\r\n`); socket.write(mail.raw); say(')');
          } else say(`* ${seq} FETCH (${parts.join(' ')})`);
        }
        return ok();
      }
      if (command === 'UID STORE') { if (readOnly) return say(`${tag} NO read-only`); for (const mail of chosen(rest.split(' ')[0])) for (const flag of rest.match(/\\\w+/g) ?? []) mail.flags.add(flag); return ok(); }
      if (command === 'APPEND') {
        const size = Number(/\{(\d+)\+?\}$/.exec(rest)[1]); const name = plain(rest.split(' ')[0]);
        const flags = /\((.*?)\)/.exec(rest)?.[1].split(' ') ?? [];
        say('+ go on'); add(name, await need(size), flags); return ok('[APPENDUID 1 101] stored');
      }
      if (command === 'LOGOUT') { say('* BYE'); ok(); return socket.end(); }
      return ok();
    });
  });
  return {
    sent, commands, refused, boxes, add, state, user, pass, connections: () => connections,
    account: { name: 'Office', from_name: 'Example Ltd', from_address: user, imap_host: host, imap_port: imapPort, imap_secure: false, smtp_host: host, smtp_port: smtpPort, smtp_secure: false, username: user, password: pass },
  };
}
