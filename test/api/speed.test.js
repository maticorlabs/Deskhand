import test from 'node:test';
import assert from 'node:assert/strict';
import { testServer } from '../support/client.js';

// scripts/test.mjs runs this file alone, so that it measures the program and not the load of other tests.
test('answers quickly with 200 jobs', async (t) => {
  const { app, raw, token } = await testServer(t);
  app.store.transaction(() => {
    for (let i = 0; i < 200; i++) {
      const job = app.store.jobs.create({ kind: 'playbook', title: `Old ${i}`, source: 'person', state: 'running' });
      for (let step = 0; step < 5; step++) app.store.steps.end(app.store.steps.create({ job_id: job.id, title: 's', tool: 'wait', input: {} }).id, 'done', { output: 'x'.repeat(2000) });
      app.store.jobs.end(job.id, 'done');
    }
  });
  for (const path of ['/jobs?limit=50', '/jobs?text=nothing-like-this', '/state', '/playbooks']) {
    const from = performance.now();
    assert.equal((await raw('GET', `/api${path}`, { headers: { authorization: `Bearer ${token}` } })).status, 200);
    assert.ok(performance.now() - from < 300, `${path} took ${Math.round(performance.now() - from)} ms`);
  }
});
