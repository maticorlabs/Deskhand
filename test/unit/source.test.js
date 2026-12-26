import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { homedir, hostname, userInfo } from 'node:os';
import { join, relative } from 'node:path';

const root = join(import.meta.dirname, '..', '..');
const files = readdirSync(root, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && !/[\\/](node_modules|\.git)([\\/]|$)/.test(`${entry.parentPath}\\`) && !entry.name.endsWith('.log'))
  .map((entry) => join(entry.parentPath, entry.name));
const texts = files.map((path) => [relative(root, path), readFileSync(path, 'utf8')]);
const without = (pattern, what, allowed = () => false) => {
  for (const [name, text] of texts) for (const [match] of text.matchAll(pattern)) assert.ok(allowed(match), `${name} contains ${what}: ${match.slice(0, 60)}`);
};

test('the source contains no paths of a PC, no real addresses and no secrets', () => {
  assert.ok(texts.length > 80, `${texts.length} files were read`);
  without(/[a-z]:[\\/]+users[\\/]+[\w.-]+/gi, 'a path of a user');
  // Reserved names only: they can never belong to a real person.
  without(/[\w.+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}/gi, 'an e-mail address', (address) => /@([\w-]+\.)*(example|test|example\.(com|org|net))$/i.test(address));
  without(/sk-ant-[\w-]{20,}|-{5}BEGIN [A-Z ]*PRIVATE KEY-{5}|gh[pousr]_\w{30,}|AKIA[0-9A-Z]{16}/g, 'a secret');
  const name = userInfo().username.toLowerCase();
  for (const [file, text] of texts) {
    const low = text.toLowerCase();
    for (const own of [homedir().toLowerCase(), homedir().replaceAll('\\', '/').toLowerCase(), `\\${name}\\`, `/${name}/`, `\\${hostname().toLowerCase()}\\`]) assert.ok(!low.includes(own), `${file} contains data of this PC`);
  }
});

test('nothing asks for administrator rights, and few packages are used', () => {
  for (const [name, text] of texts) if (/^(src[\\/]|start\.cmd|stop\.cmd)/.test(name)) assert.ok(!/-verb\s+runas|requireAdministrator|shellexecute/i.test(text), name);
  const { dependencies, devDependencies = {} } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
  assert.ok(Object.keys({ ...dependencies, ...devDependencies }).length <= 6);
  for (const version of Object.values(dependencies)) assert.match(version, /^\d+\.\d+\.\d+$/, 'versions are fixed');
});
