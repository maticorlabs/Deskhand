import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Store } from '../../src/store/db.js';
import { MIGRATIONS } from '../../src/store/schema.js';
import { tempFolder } from '../support/temp.js';

function open(t) {
  const path = join(tempFolder(t), 'test.db');
  const store = new Store(path);
  t.after(() => store.close());
  return { store, path };
}
const step = (store, job, tool = 'file_read') => store.steps.create({ job_id: job.id, title: 'Read', tool, input: { path: 'a' } });

test('data survives closing and opening again', (t) => {
  const { store, path } = open(t);
  store.settings.set('theme', { dark: true });
  const playbook = store.playbooks.create({ name: 'Morning', description: '', params: [], steps: [{ tool: 'wait' }] });
  const schedule = store.schedules.create({ playbook_id: playbook.id, params: { who: 'x' }, kind: 'daily', time: '08:00', active: true, next_run_at: '2030-01-01T08:00:00.000Z' });
  store.rules.save({ rule_key: 'press:x', scope: 'playbooks', label: 'Press x' });
  const job = store.jobs.create({ kind: 'goal', title: 'Old job', source: 'person' });
  store.steps.end(step(store, job).id, 'done', { output: 'result' });
  store.jobs.end(job.id, 'done', { summary: 'ok' });
  const before = [store.schedules.get(schedule.id), store.rules.byKey('press:x'), store.jobs.get(job.id), store.steps.forJob(job.id)];
  store.close();
  const again = new Store(path);
  t.after(() => again.close());
  assert.deepEqual([again.schedules.get(schedule.id), again.rules.byKey('press:x'), again.jobs.get(job.id), again.steps.forJob(job.id)], before);
  assert.deepEqual(again.settings.get('theme'), { dark: true });
  assert.deepEqual(again.playbooks.get(playbook.id).steps, [{ tool: 'wait' }]);
  assert.equal(again.playbooks.byName('morning').id, playbook.id);
});

test('a job keeps its steps in order and is removed with them', (t) => {
  const { store } = open(t);
  const job = store.jobs.create({ kind: 'goal', title: 'A', source: 'person' });
  assert.equal(step(store, job).seq, 1);
  assert.equal(step(store, job).seq, 2);
  assert.equal(store.jobs.remove(job.id), false, 'a live job cannot be removed');
  assert.ok(store.jobs.end(job.id, 'done', { summary: 'ok' }));
  assert.ok(!store.jobs.end(job.id, 'failed'), 'an ended job does not change any more');
  assert.ok(store.jobs.remove(job.id));
  assert.deepEqual(store.steps.forJob(job.id), []);
});

test('after a restart live jobs are interrupted and approvals cancelled', (t) => {
  const { store } = open(t);
  const job = store.jobs.create({ kind: 'goal', title: 'A', source: 'person', state: 'running' });
  const one = step(store, job);
  const approval = store.approvals.create({ job_id: job.id, step_id: one.id, kind: 'approval', category: 'send', title: 'Send?', details: [],
    reason: '', warnings: [], fingerprint: 'x', expires_at: new Date(Date.now() + 1000).toISOString() });
  assert.deepEqual(store.jobs.interruptAll(), [job.id]);
  assert.equal(store.jobs.get(job.id).state, 'interrupted');
  assert.equal(store.approvals.get(approval.id).state, 'cancelled');
  assert.equal(store.steps.get(one.id).state, 'stopped');
});

test('an approval is decided once', (t) => {
  const { store } = open(t);
  const job = store.jobs.create({ kind: 'goal', title: 'A', source: 'person' });
  const approval = store.approvals.create({ job_id: job.id, step_id: step(store, job).id, kind: 'approval', category: 'send', title: '', details: [],
    reason: '', warnings: [], fingerprint: 'x', expires_at: '2030-01-01T00:00:00.000Z' });
  assert.ok(store.approvals.decide(approval.id, 'denied'));
  assert.ok(!store.approvals.decide(approval.id, 'approved'));
  assert.equal(store.approvals.get(approval.id).state, 'denied');
});

test('a due schedule is claimed once', (t) => {
  const { store } = open(t);
  const playbook = store.playbooks.create({ name: 'P', description: '', params: [], steps: [] });
  const due = '2026-01-01T08:00:00.000Z';
  const { id } = store.schedules.create({ playbook_id: playbook.id, params: {}, kind: 'daily', time: '08:00', active: true, next_run_at: due });
  assert.equal(store.schedules.due('2026-01-01T07:59:59.000Z').length, 0);
  assert.equal(store.schedules.due('2026-01-01T08:00:01.000Z')[0].playbook_name, 'P');
  assert.ok(store.schedules.claim(id, due, '2026-01-02T08:00:00.000Z', true));
  assert.ok(!store.schedules.claim(id, due, '2026-01-02T08:00:00.000Z', true));
  store.playbooks.remove(playbook.id);
  assert.deepEqual(store.schedules.list(), []);
});

test('search finds text in steps and treats % and _ as normal characters', (t) => {
  const { store } = open(t);
  const a = store.jobs.create({ kind: 'goal', title: 'First', source: 'person' });
  const b = store.jobs.create({ kind: 'goal', title: '100% sure', source: 'person' });
  store.steps.end(step(store, a).id, 'done', { output: 'Invoice 4711 found' });
  assert.deepEqual(store.jobs.search({ text: 'invoice 47' }).map((job) => job.id), [a.id]);
  assert.deepEqual(store.jobs.search({ text: '%' }).map((job) => job.id), [b.id]);
  assert.deepEqual(store.jobs.search({ state: 'done' }), []);
});

test('counters stop at the limit', (t) => {
  const { store } = open(t);
  assert.ok(store.countUp('linkedin', '2026-01-01', 2));
  assert.ok(store.countUp('linkedin', '2026-01-01', 2));
  assert.ok(!store.countUp('linkedin', '2026-01-01', 2));
  assert.ok(store.countUp('linkedin', '2026-01-02', 2));
});

test('a failed transaction leaves nothing behind', (t) => {
  const { store } = open(t);
  assert.throws(() => store.transaction(() => { store.settings.set('a', 1); throw new Error('no'); }), /no/);
  assert.equal(store.settings.get('a'), null);
});

test('playbooks of an older version stay as they are and count as checked', (t) => {
  const path = join(tempFolder(t), 'old.db');
  const old = new DatabaseSync(path);
  old.exec(MIGRATIONS[0]);
  old.exec("INSERT INTO playbooks (name, params, steps, created_at, updated_at) VALUES ('Old', '[]', '[]', 'x', 'x'); PRAGMA user_version = 1");
  old.close();
  const store = new Store(path);
  t.after(() => store.close());
  assert.equal(store.playbooks.byName('Old').unchecked, 0);
  assert.equal(store.playbooks.create({ name: 'New', description: '', params: [], steps: [] }).unchecked, 0);
});

test('an old database is copied before it is changed, a newer one is refused', (t) => {
  const { store, path } = open(t);
  store.settings.set('keep', 1);
  store.close();
  MIGRATIONS.push('CREATE TABLE later (id INTEGER PRIMARY KEY) STRICT;');
  try {
    const changed = new Store(path);
    assert.equal(changed.settings.get('keep'), 1);
    changed.close();
    assert.ok(existsSync(`${path}.v${MIGRATIONS.length - 1}`));
  } finally { MIGRATIONS.pop(); }
  assert.throws(() => new Store(path), /newer version/);
  const raw = new DatabaseSync(path);
  assert.equal(raw.prepare('PRAGMA user_version').get().user_version, MIGRATIONS.length + 1);
  raw.close();
});
