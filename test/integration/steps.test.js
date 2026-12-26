import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { testApp } from '../support/app.js';
import { tempFolder } from '../support/temp.js';

test('commands', async (t) => {
  const app = await testApp(t);
  const files = app.config.paths.files;

  await t.test('a reading command runs at once and returns its output, also with umlauts', async () => {
    const step = await app.one('run_powershell', { script: 'Write-Output "Größe: $(1+1)"' });
    assert.equal(step.state, 'done', step.error);
    assert.equal(step.output, 'Größe: 2');
    assert.equal(step.decision, 'allowed');
  });

  await t.test('another command shows its exact text and runs only after approval', async () => {
    const script = "Set-Content -Path made.txt -Value 'x'";
    const denied = await app.one('run_powershell', { script }, false);
    assert.equal(denied.state, 'denied');
    assert.ok(!existsSync(join(files, 'made.txt')));
    const done = await app.one('run_powershell', { script }, (question) => {
      assert.equal(question.details[0].value, script);
      assert.ok(!existsSync(join(files, 'made.txt')));
      return { approve: true };
    });
    assert.equal(done.state, 'done', done.error);
    assert.equal(done.decision, 'approved');
    assert.ok(existsSync(join(files, 'made.txt')));
  });

  await t.test('a parameter cannot break out of the command', async () => {
    const evil = `'"; Set-Content hacked.txt x; $(Set-Content hacked.txt x) \u2019; Set-Content hacked.txt x`;
    const job = app.play([{ tool: 'run_powershell', input: { script: 'Write-Output "Value: {{name}}"' } }], { name: evil });
    await app.ended(job.id);
    const [step] = app.store.steps.forJob(job.id);
    assert.equal(step.output, `Value: ${evil}`);
    assert.ok(!existsSync(join(files, 'hacked.txt')));
  });

  await t.test('failures and the time limit are explained', async () => {
    const failed = await app.one('run_powershell', { script: 'Write-Output before; throw "broken"' }, true);
    assert.equal(failed.state, 'failed');
    assert.match(failed.error, /code 1[\s\S]*before[\s\S]*broken/);
    const shown = await app.one('run_powershell', { script: 'Write-Output before; Get-Item missing.txt; Write-Output after' }, true);
    assert.match(shown.error, /code 1[\s\S]*before[\s\S]*after[\s\S]*missing\.txt/);
    // An empty card reader or DVD drive makes Get-PSDrive note such an error by itself.
    const hidden = await app.one('run_powershell', { script: 'Get-Item missing.txt -ErrorAction SilentlyContinue; Write-Output after' }, true);
    assert.equal(hidden.state, 'done', hidden.error);
    assert.equal(hidden.output, 'after');
    const slow = await app.one('run_powershell', { script: 'Write-Output started; Start-Sleep 30', timeout_seconds: 3 });
    assert.match(slow.error, /time limit of 3 seconds/);
  });

  await t.test('a program gets its arguments unchanged', async () => {
    const args = ['-p', 'JSON.stringify(process.argv.slice(1))', 'a b', '"q"', '$(x)', '&calc'];
    const step = await app.one('run_program', { program: 'node', args }, true);
    assert.deepEqual(JSON.parse(step.output), args.slice(2));
    assert.match(step.questions[0].details[1].value, /node\.exe$/i);
  });

  await t.test('child processes get no keys from the environment', async () => {
    process.env.ANTHROPIC_TEST_ONLY = 'key-1234';
    const step = await app.one('run_program', { program: 'node', args: ['-p', 'String(process.env.ANTHROPIC_TEST_ONLY)'] }, true);
    delete process.env.ANTHROPIC_TEST_ONLY;
    assert.equal(step.output, 'undefined');
  });
});

test('files', async (t) => {
  const app = await testApp(t);
  const files = app.config.paths.files;

  await t.test('create, append, read, list, copy, move', async () => {
    const made = await app.one('write_file', { path: 'a.txt', text: 'Zeile ä\n' });
    assert.equal(made.state, 'done', made.error);
    assert.match((await app.one('write_file', { path: 'a.txt', text: 'x' })).error, /already exists/);
    await app.one('write_file', { path: 'a.txt', text: 'two', mode: 'append' });
    assert.equal((await app.one('read_file', { path: 'a.txt' })).output, 'Zeile ä\ntwo');
    assert.equal((await app.one('copy_file', { from: 'a.txt', to: 'sub/b.txt' })).state, 'done');
    assert.equal((await app.one('move_file', { from: 'sub/b.txt', to: 'c.txt' })).state, 'done');
    assert.match((await app.one('list_files', {})).output, /a\.txt[\s\S]*c\.txt[\s\S]*sub\\/);
    assert.match((await app.one('move_file', { from: 'a.txt', to: 'c.txt' })).error, /already exists/);
  });

  await t.test('replacing asks, and a file changed meanwhile asks again', async () => {
    let asked = 0;
    const step = await app.one('write_file', { path: 'a.txt', text: 'new', mode: 'replace' }, () => {
      if (++asked === 1) writeFileSync(join(files, 'a.txt'), 'changed by someone else');
      return { approve: true };
    });
    assert.equal(asked, 2);
    assert.match(step.questions[1].warnings[0], /changed after the last answer/);
    assert.equal(readFileSync(join(files, 'a.txt'), 'utf8'), 'new');
  });

  await t.test('files that can start programs ask first; other folders are refused', async () => {
    assert.equal((await app.one('write_file', { path: 'run.bat', text: 'x' }, false)).state, 'denied');
    for (const name of ['a.pyw', 'a.xll', 'a.docm', 'a.settingcontent-ms', 'desktop.ini']) assert.equal((await app.one('write_file', { path: name, text: 'x' }, false)).state, 'denied', name);
    writeFileSync(join(files, 'old.bat'), 'rem old');
    assert.match((await app.one('write_file', { path: 'old.bat', text: 'x', mode: 'replace' }, false)).questions[0].warnings.join(), /will be lost/);
    assert.equal((await app.one('copy_file', { from: 'a.txt', to: 'a.ps1' }, false)).state, 'denied');
    assert.match((await app.one('read_file', { path: '..\\runtime.json' })).error, /outside the allowed folders/);
    assert.match((await app.one('read_file', { path: 'C:\\Windows\\win.ini' })).error, /outside/);
    const extra = join(tempFolder(), 'work'); mkdirSync(extra); writeFileSync(join(extra, 'n.txt'), 'ok');
    app.settings.change({ folders: [extra] });
    assert.equal((await app.one('read_file', { path: join(extra, 'n.txt') })).output, 'ok');
    assert.throws(() => app.settings.change({ folders: ['C:\\'] }), /whole drive/);
  });

  await t.test('deleting asks and uses the Recycle Bin', async () => {
    const calls = []; const real = app.helper.call;
    app.helper.call = async (op, args) => { calls.push([op, args.path]); return {}; };
    const step = await app.one('delete_file', { path: 'a.txt' }, true);
    app.helper.call = real;
    assert.equal(step.questions[0].category, 'delete');
    assert.deepEqual(calls, [['recycle', step.questions[0].details[0].value]]);
  });
});

test('person and text steps', async (t) => {
  const app = await testApp(t);
  const job = app.play([
    { tool: 'ask_person', input: { question: 'Which city?' }, save_as: 'city' },
    { tool: 'wait_for_person', input: { task: 'Press the last button' } },
    { tool: 'pick_text', input: { text: 'Order\nNumber: {{steps.city}}-77 ok\nEnd', after: 'number:', before: ' ok' }, save_as: 'number' },
    { tool: 'write_file', input: { path: 'n.txt', text: '{{steps.number}} on {{today}}' } },
  ]);
  const first = await app.question();
  assert.equal(first.kind, 'person');
  assert.equal(app.store.jobs.get(job.id).state, 'waiting');
  app.approvals.decide(first.id, { approve: true, answer: 'Oslo' });
  const second = await app.question();
  app.approvals.decide(second.id, { approve: true });
  assert.equal((await app.ended(job.id)).state, 'done');
  assert.match(readFileSync(join(app.config.paths.files, 'n.txt'), 'utf8'), /^Oslo-77 on \d{4}-\d\d-\d\d$/);
});
