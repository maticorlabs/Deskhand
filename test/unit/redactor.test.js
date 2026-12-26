import test from 'node:test';
import assert from 'node:assert/strict';
import { Redactor } from '../../src/security/redactor.js';
import { testSecret } from '../support/temp.js';

test('a secret disappears in every form in which it could travel', () => {
  const secret = testSecret();
  const redactor = new Redactor();
  redactor.add('password of Shop', secret);
  const forms = [secret, JSON.stringify({ a: secret }), encodeURIComponent(secret), Buffer.from(secret).toString('base64'),
    Buffer.from(secret, 'utf16le').toString('base64'), secret.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;')];
  for (const form of forms) {
    const clean = redactor.clean(`before ${form} after`);
    assert.match(clean, /^before .*\[hidden: password of Shop\].* after$/);
    assert.ok(!clean.includes(form));
  }
});

test('the longer secret wins and replacement text is taken literally', () => {
  const redactor = new Redactor();
  redactor.add('short', 'abcd');
  redactor.add("long $& $1", 'abcdef');
  assert.equal(redactor.clean('xabcdefx abcd'), 'x[hidden: long $& $1]x [hidden: short]');
});

test('objects are cleaned completely, other values stay', () => {
  const redactor = new Redactor();
  redactor.add('p', 'geheim-1');
  assert.deepEqual(redactor.cleanAll({ a: ['x geheim-1', 3, null, true], 'geheim-1': { b: 'geheim-1' } }),
    { a: ['x [hidden: p]', 3, null, true], '[hidden: p]': { b: '[hidden: p]' } });
});

test('very short values are not registered', () => {
  const redactor = new Redactor();
  redactor.add('p', 'abc');
  assert.equal(redactor.clean('abc'), 'abc');
});
