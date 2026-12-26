import test from 'node:test';
import assert from 'node:assert/strict';
import { check, toJsonSchema } from '../../src/core/schema.js';

const person = {
  type: 'object', required: ['name'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 5, trim: true },
    age: { type: 'integer', minimum: 0, maximum: 150 },
    kind: { type: 'string', enum: ['a', 'b'], default: 'a' },
    tags: { type: 'array', items: { type: 'string' }, maxItems: 2 },
    extra: { type: 'object', additionalProperties: { type: 'string' }, maxProperties: 2 },
  },
};

test('valid input is trimmed and gets defaults', () => {
  assert.deepEqual(check(person, { name: ' Ann ', age: 3 }), { name: 'Ann', age: 3, kind: 'a' });
});

test('every kind of wrong input names its field', () => {
  const cases = [
    [{}, 'name'], [{ name: '' }, 'name'], [{ name: 'abcdef' }, 'name'], [{ name: 5 }, 'name'],
    [{ name: 'a', age: 1.5 }, 'age'], [{ name: 'a', age: -1 }, 'age'], [{ name: 'a', age: '3' }, 'age'],
    [{ name: 'a', kind: 'c' }, 'kind'], [{ name: 'a', other: 1 }, 'other'], [{ name: 'a', tags: ['x', 'y', 'z'] }, 'tags'],
    [{ name: 'a', tags: ['x', 1] }, 'tags[1]'], [{ name: 'a', extra: { q: 1 } }, 'extra.q'], [{ name: 'a\0' }, 'name'],
  ];
  for (const [input, field] of cases) {
    assert.throws(() => check(person, input), (error) => error.status === 400 && error.field === field, JSON.stringify(input));
  }
  assert.throws(() => check(person, null), /must be an object/);
  assert.throws(() => check(person, []), /must be an object/);
});

test('names that change the prototype are refused', () => {
  assert.throws(() => check(person, JSON.parse('{"name":"a","extra":{"__proto__":"x"}}')), /not allowed/);
  assert.throws(() => check(person, JSON.parse('{"name":"a","__proto__":{"admin":true}}')), /not a known field/);
});

test('the exported schema is closed and has no private words', () => {
  const schema = toJsonSchema(person);
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.properties.name.trim, undefined);
  assert.deepEqual(schema.properties.extra.additionalProperties, { type: 'string' });
});
