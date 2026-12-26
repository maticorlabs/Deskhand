import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { NeedsApproval } from '../../src/core/executor.js';
import { StepError } from '../../src/errors.js';
import { testApp } from '../support/app.js';

/** Replaces the tools by one whose behaviour the test controls. */
function fakeTool(app, tool) {
  const full = { name: 'fake', title: 'Fake', schema: { type: 'object', properties: { text: { type: 'string', default: '' } } }, ...tool };
  const real = app.tools.get.bind(app.tools);
  app.tools.get = (name) => (name === 'fake' ? full : real(name));
}
const ask = (more = {}) => ({ level: 'ask', category: 'send', title: 'Send this?', details: [{ label: 'Text', value: 'a' }], ruleKey: 'fake:a', ...more });

test('jobs run one after another; a failed step ends the job unless it may continue', async (t) => {
  const app = await testApp(t);
  const first = app.play([{ tool: 'ask_person', input: { question: '?' } }]);
  const second = app.play([
    { tool: 'read_file', input: { path: 'missing.txt' }, on_error: 'continue' }, { tool: 'nothing', input: {}, on_error: 'continue' },
    { tool: 'wait', input: { seconds: 'x' } }, { tool: 'wait', input: { seconds: 1 } }]);
  const question = await app.question();
  assert.equal(app.store.jobs.get(second.id).state, 'queued');
  app.approvals.decide(question.id, { approve: true, answer: '' });
  await app.ended(first.id);
  const job = await app.ended(second.id);
  assert.equal(job.state, 'failed');
  assert.match(job.error, /^Step 3 .*seconds must be a number/);
  assert.deepEqual(app.store.steps.forJob(second.id).map((step) => step.state), ['failed', 'failed', 'failed']);
});

test('rules', async (t) => {
  const app = await testApp(t);
  let judgement = ask(); let runs = 0;
  fakeTool(app, { assess: () => judgement, run: () => { runs++; return { text: 'sent' }; } });

  await app.one('fake', {}, () => ({ approve: true, always: true }));
  const again = await app.one('fake', {});
  assert.equal(again.decision, 'rule');
  assert.equal(runs, 2);
  assert.equal(app.store.rules.list()[0].uses, 1);

  judgement = ask({ ruleKey: 'fake:b' });
  assert.equal((await app.one('fake', {}, false)).state, 'denied', 'another target is not covered');

  judgement = ask({ ruleKey: null, category: 'pay' });
  const job = app.play([{ tool: 'fake', input: {} }]);
  const question = await app.question();
  assert.throws(() => app.approvals.decide(question.id, { approve: true, always: true }), /cannot be allowed permanently/);
  app.approvals.decide(question.id, { approve: false });
  assert.throws(() => app.approvals.decide(question.id, { approve: true }), /already answered/);
  await app.ended(job.id);
  assert.equal(runs, 2);

  // A rule for playbooks does not cover steps that an AI chose.
  judgement = ask();
  app.engine.setRunner('goal', async (run) => ({ summary: (await app.executor.step(run, { tool: 'fake', input: {} })).state }));
  const goal = app.engine.add({ kind: 'goal', title: 'G', source: 'person' });
  app.approvals.decide((await app.question()).id, { approve: false });
  assert.equal((await app.ended(goal.id)).summary, 'denied');
});

test('an answer that comes too late is a no', async (t) => {
  const app = await testApp(t);
  fakeTool(app, { assess: () => ask(), run: () => { throw new Error('must not run'); } });
  app.settings.get = () => 0.005;
  const job = app.play([{ tool: 'fake', input: {} }]);
  assert.equal((await app.ended(job.id)).state, 'failed');
  const [step] = app.store.steps.forJob(job.id);
  assert.equal(step.decision, 'expired');
  assert.match(step.error, /Nobody answered in time/);
});

test('an effect that only shows while running is asked for, and changed content is asked for again', async (t) => {
  const app = await testApp(t);
  const contents = ['one', 'two', 'two']; const seen = [];
  fakeTool(app, {
    assess: () => ({ level: 'allow' }),
    run: (input, ctx) => {
      const now = contents.shift();
      if (ctx.grant?.facts !== now) throw new NeedsApproval(ask({ facts: now, details: [{ label: 'Text', value: now }] }));
      return { text: `sent ${now}` };
    },
  });
  const step = await app.one('fake', {}, (question) => { seen.push(question.details[0].value); return { approve: true }; });
  assert.deepEqual(seen, ['one', 'two']);
  assert.match(step.questions[1].warnings[0], /changed/);
  assert.equal(step.output, 'sent two');
});

test('refused steps never run, and unexpected errors stay out of the interface', async (t) => {
  const app = await testApp(t);
  fakeTool(app, { assess: (input) => (input.text ? { level: 'allow' } : { level: 'refuse', reason: 'Not here.', hint: 'Elsewhere.' }), run: () => { throw new TypeError('internal detail'); } });
  app.quiet = true;
  const refused = await app.one('fake', {});
  assert.deepEqual([refused.state, refused.error, refused.hint], ['refused', 'Not here.', 'Elsewhere.']);
  const broken = await app.one('fake', { text: 'x' });
  assert.match(broken.error, /unexpected error/);
  assert.ok(!broken.error.includes('internal detail'));
});

test('a refusal that arises while the question is open wins', async (t) => {
  const app = await testApp(t);
  let judgement = ask(); let runs = 0;
  fakeTool(app, { assess: () => judgement, run: () => { runs++; return { text: 'x' }; } });
  const step = await app.one('fake', {}, () => { judgement = { ...judgement, level: 'refuse', reason: 'Not any more.' }; return { approve: true }; });
  assert.deepEqual([step.state, runs], ['refused', 0]);
});

test('a stopped session leaves no timer behind', async (t) => {
  const app = await testApp(t);
  const { job } = app.engine.openSession({ title: 'Session', idleMs: 40 });
  await app.engine.stop(job.id);
  await new Promise((done) => setTimeout(done, 120)); // an error in the timer would fail this file
  assert.equal(app.store.jobs.get(job.id).state, 'stopped');
});

test('results and errors never contain a known secret', async (t) => {
  const app = await testApp(t);
  app.redactor.add('password of X', 'geheim-4711');
  fakeTool(app, { assess: () => ask({ details: [{ label: 'Text', value: 'pw geheim-4711' }] }), run: () => { throw new StepError('bad geheim-4711', 'see geheim-4711'); } });
  await app.one('fake', { text: 'geheim-4711' }, true);
  const everything = JSON.stringify([app.store.all('SELECT * FROM steps'), app.store.all('SELECT * FROM approvals'), app.store.all('SELECT title, summary, error FROM jobs'), app.store.all('SELECT * FROM log')]);
  assert.ok(!everything.includes('geheim-4711'));
  assert.ok(everything.includes('hidden: password of X'));
});

test('stop', async (t) => {
  const app = await testApp(t);

  await t.test('ends a running command with its children within two seconds', async () => {
    const script = "$p = Start-Process ping -ArgumentList '-n 60 127.0.0.1' -WindowStyle Hidden -PassThru; Set-Content pid.txt $p.Id; Start-Sleep 60";
    const job = app.play([{ tool: 'run_powershell', input: { script } }, { tool: 'wait', input: { seconds: 1 } }]);
    app.approvals.decide((await app.question()).id, { approve: true });
    const file = join(app.config.paths.files, 'pid.txt');
    const pid = await app.until('the child process', () => existsSync(file) && Number(app.store && execFileSync('cmd', ['/c', 'type', file]).toString().trim()));
    const start = Date.now();
    await app.engine.stopAll();
    assert.ok(Date.now() - start < 2000, `took ${Date.now() - start} ms`);
    assert.equal(app.store.jobs.get(job.id).state, 'stopped');
    assert.equal(app.store.steps.forJob(job.id).length, 1);
    await app.until('the end of the child process', () => !execFileSync('tasklist', ['/FI', `PID eq ${pid}`]).toString().includes('PING'), 5000);
  });

  await t.test('nothing starts until resume; waiting questions are cancelled', async () => {
    assert.throws(() => app.play([{ tool: 'wait', input: { seconds: 1 } }]), /Everything is stopped/);
    app.engine.resume();
    const waiting = app.play([{ tool: 'ask_person', input: { question: '?' } }]);
    const queued = app.play([{ tool: 'wait', input: { seconds: 1 } }]);
    const question = await app.question();
    await app.engine.stopAll();
    assert.equal(app.store.approvals.get(question.id).state, 'cancelled');
    assert.throws(() => app.approvals.decide(question.id, { approve: true }), /already answered/);
    assert.equal(app.store.jobs.get(waiting.id).state, 'stopped');
    assert.equal(app.store.jobs.get(queued.id).state, 'stopped');
    app.engine.resume();
  });

  await t.test('one job can be stopped alone', async () => {
    const job = app.play([{ tool: 'wait', input: { seconds: 60 } }]);
    await app.until('the start', () => app.store.steps.last(job.id));
    assert.equal((await app.engine.stop(job.id)).state, 'stopped');
    assert.equal((await app.one('wait', { seconds: 1 })).state, 'done');
  });
});

test('a session of the Claude app holds the PC, allows one step at a time and closes when idle', async (t) => {
  const app = await testApp(t);
  const { job } = app.engine.openSession({ title: 'Claude', idleMs: 400 });
  assert.throws(() => app.engine.openSession({ title: 'Other' }), /busy/);
  const queued = app.play([{ tool: 'wait', input: { seconds: 1 } }]);
  const slow = app.engine.sessionStep(job.id, { tool: 'wait', input: { seconds: 1 } });
  assert.throws(() => app.engine.sessionStep(job.id, { tool: 'wait', input: { seconds: 1 } }), /not finished/);
  assert.equal((await slow).state, 'done');
  assert.equal(app.store.jobs.get(queued.id).state, 'queued');
  const closed = await app.ended(job.id);
  assert.equal(closed.state, 'done');
  assert.match(closed.summary, /no further step/);
  assert.throws(() => app.engine.sessionStep(job.id, { tool: 'wait', input: { seconds: 1 } }), /has ended/);
  assert.equal((await app.ended(queued.id)).state, 'done');
});
