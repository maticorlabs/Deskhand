import test from 'node:test';
import assert from 'node:assert/strict';

process.env.TZ = 'Europe/Berlin'; // must be set before the first date
const { nextRun } = await import('../../src/core/scheduler.js');
const at = (text) => new Date(text);
const next = (plan, after, last) => nextRun(plan, at(after), last ? at(last) : null)?.toISOString();

test('daily runs keep the local time across daylight saving time', () => {
  assert.equal(new Date('2026-07-01T00:00:00Z').getHours(), 2, 'the test runs in Berlin time');
  const daily = { kind: 'daily', time: '08:00' };
  assert.equal(next(daily, '2026-03-28T06:59:00Z'), '2026-03-28T07:00:00.000Z');
  assert.equal(next(daily, '2026-03-28T07:00:00Z'), '2026-03-29T06:00:00.000Z', 'summer time begins');
  assert.equal(next(daily, '2026-10-24T06:00:00Z'), '2026-10-25T07:00:00.000Z', 'summer time ends');
});

test('an hour that does not exist moves on, a doubled hour runs once', () => {
  const night = { kind: 'daily', time: '02:30' };
  assert.equal(next(night, '2026-03-28T12:00:00Z'), '2026-03-29T01:30:00.000Z');
  const first = next(night, '2026-10-24T12:00:00Z');
  assert.equal(first, '2026-10-25T00:30:00.000Z');
  assert.equal(next(night, '2026-10-25T00:30:05Z', first), '2026-10-26T01:30:00.000Z');
});

test('weekdays, intervals and single runs', () => {
  assert.equal(next({ kind: 'weekdays', time: '09:00' }, '2026-01-02T10:00:00Z'), '2026-01-05T08:00:00.000Z', 'from Friday to Monday');
  const interval = { kind: 'interval', minutes: 30 };
  assert.equal(next(interval, '2026-01-01T10:00:00Z'), '2026-01-01T10:30:00.000Z');
  assert.equal(next(interval, '2026-01-01T10:30:07Z', '2026-01-01T10:30:00Z'), '2026-01-01T11:00:00.000Z', 'no drift');
  assert.equal(next(interval, '2026-01-03T10:10:00Z', '2026-01-01T10:30:00Z'), '2026-01-03T10:30:00.000Z', 'no bulk repetition');
  const once = { kind: 'once', at: '2026-05-01T12:00' };
  assert.equal(next(once, '2026-01-01T00:00:00Z'), '2026-05-01T10:00:00.000Z');
  assert.equal(next(once, '2026-05-01T10:00:00Z', '2026-05-01T10:00:00Z'), undefined);
  assert.equal(next({ kind: 'once', at: '2026-02-31T12:00' }, '2026-01-01T00:00:00Z'), undefined);
});
