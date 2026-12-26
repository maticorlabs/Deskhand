import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { Helper } from '../../src/platform/helper.js';
import { Redactor } from '../../src/security/redactor.js';
import { Vault, generatePassword, siteOrigin } from '../../src/security/vault.js';
import { Store } from '../../src/store/db.js';
import { tempFolder, testSecret } from '../support/temp.js';

const helper = new Helper();
test.after(() => helper.close());

function setup(t) {
  const path = join(tempFolder(t), 'test.db');
  const store = new Store(path);
  t.after(() => store.close());
  const redactor = new Redactor();
  return { path, store, redactor, vault: new Vault({ store, helper, redactor }) };
}

test('credentials are encrypted in the file and readable only for their place', async (t) => {
  const { path, vault, redactor } = setup(t);
  const secret = testSecret(); const username = `user-${secret.length}-anna.example`;
  const saved = await vault.save({ name: 'Shop', kind: 'site', target: 'https://Shop.example/login?a=1', username, secret });
  assert.equal(saved.target, 'https://shop.example');
  assert.ok(!JSON.stringify([saved, vault.list()]).includes(secret));
  const file = readFileSync(path, 'latin1') + (existsSync(`${path}-wal`) ? readFileSync(`${path}-wal`, 'latin1') : '');
  assert.ok(!file.includes(username) && !file.includes(secret.slice(3, 20)));

  assert.deepEqual(await vault.open('shop', { kind: 'site', target: 'https://shop.example' }), { username, secret });
  assert.match(redactor.clean(`x ${secret}`), /hidden: password of Shop/);
  for (const target of ['https://shop.example.evil.example', 'http://shop.example', 'https://shop.example:8443', 'https://www.shop.example']) {
    await assert.rejects(vault.open('Shop', { kind: 'site', target }), /belongs to/, target);
  }
  await assert.rejects(vault.open('Shop', { kind: 'mail', target: 'https://shop.example' }), /belongs to/);
  await assert.rejects(vault.open('Other', { kind: 'site', target: 'https://shop.example' }), /no credential named/);
});

test('a changed address needs the password again', async (t) => {
  const { vault } = setup(t);
  const { id } = await vault.save({ name: 'A', kind: 'site', target: 'https://a.example', username: 'u', secret: 'geheim-1' });
  await assert.rejects(vault.save({ id, name: 'A', kind: 'site', target: 'https://evil.example' }), /again when the address changes/);
  const renamed = await vault.save({ id, name: 'B', kind: 'site', target: 'https://a.example' });
  assert.equal(renamed.name, 'B');
  assert.equal((await vault.open('B', { kind: 'site', target: 'https://a.example' })).secret, 'geheim-1');
  await assert.rejects(vault.save({ name: 'b', kind: 'site', target: 'https://c.example', username: 'u', secret: 'geheim-2' }), /already is a credential/);
});

test('an entry of another user gives an explanation', async (t) => {
  const { store, vault } = setup(t);
  store.credentials.create({ name: 'Old', kind: 'site', target: 'https://a.example', username_enc: 'AAAA', secret_enc: 'AAAA' });
  await assert.rejects(vault.open('Old', { kind: 'site', target: 'https://a.example' }), /cannot decrypt/);
});

test('addresses are reduced to their origin; http only on this PC', () => {
  assert.equal(siteOrigin('portal.example/register'), 'https://portal.example');
  assert.equal(siteOrigin('http://127.0.0.1:8080/x'), 'http://127.0.0.1:8080');
  for (const bad of ['http://portal.example', 'ftp://a.example', 'javascript://a', 'https://u:p@a.example', 'http://127.0.0.1.evil.example', '']) {
    assert.throws(() => siteOrigin(bad), /./, bad);
  }
});

test('generated passwords are long, mixed and different', () => {
  const many = Array.from({ length: 50 }, () => generatePassword());
  assert.equal(new Set(many).size, 50);
  for (const password of many) assert.match(password, /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[!#%+\-_=?]).{20}$/);
});

test('the helper describes a PowerShell text without running it', async () => {
  const info = await helper.call('parse', { script: "Get-ChildItem -Path 'C:\\a' | Remove-Item -Force; & $x; $env:T = [IO.File]::ReadAllText('b')" });
  assert.deepEqual(info.commands.map((command) => command.name), ['Get-ChildItem', 'Remove-Item', '']);
  assert.ok(info.kinds.includes('InvokeMemberExpressionAst'));
  assert.ok(info.variables.includes('env:T'));
  const broken = await helper.call('parse', { script: 'Get-Item (' });
  assert.ok(broken.errors.length > 0);
});

test('the helper survives errors, and a request that hangs ends the helper but not the program', async () => {
  await assert.rejects(helper.call('nothing'), /Unknown operation/);
  await assert.rejects(helper.call('ping', { wait: 5000 }, { timeout: 100 }), /in time/);
  assert.ok((await helper.call('ping')).version);
  await assert.rejects(helper.call('ping', {}, { signal: AbortSignal.abort() }), { name: 'AbortError' });
});
