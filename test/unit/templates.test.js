import test from 'node:test';
import assert from 'node:assert/strict';
import { builtIn, convert, fill, fillCode, namesIn } from '../../src/core/templates.js';

test('values are filled in everywhere, once, and unknown names are reported', () => {
  const values = { name: 'Ann {{today}}', 'steps.a': '7' };
  assert.deepEqual(fill({ a: ['Hi {{ Name }}', 3], b: '{{steps.a}}{{steps.a}}' }, values), { a: ['Hi Ann {{today}}', 3], b: '77' });
  assert.throws(() => fill('{{other}}', values), /"other" is not known/);
  assert.throws(() => fill('{{constructor}}', values), /not known/);
  assert.deepEqual([...namesIn({ a: '{{x}} {{steps.y}}', b: ['{{X}}'] })], ['x', 'steps.y']);
});

test('in code a value becomes a variable, never text', () => {
  const result = fillCode('Get-Item "{{path}}\\{{steps.a}}"', { path: '"; Remove-Item *; "', 'steps.a': 'b' });
  assert.equal(result.code, 'Get-Item "${dh_path}\\${dh_steps_a}"');
  assert.deepEqual(result.values, { dh_path: '"; Remove-Item *; "', dh_steps_a: 'b' });
});

test('numbers and yes/no may come from text', () => {
  const schema = { properties: { n: { type: 'integer' }, b: { type: 'boolean' }, s: { type: 'string' } } };
  assert.deepEqual(convert(schema, { n: '12', b: 'Yes', s: '12' }), { n: 12, b: true, s: '12' });
  assert.deepEqual(convert(schema, { n: 'x', b: 'maybe' }), { n: 'x', b: 'maybe' });
});

test('date and time are local', () => {
  assert.deepEqual(builtIn(new Date(2026, 0, 5, 7, 3)), { today: '2026-01-05', now: '2026-01-05 07:03' });
});
