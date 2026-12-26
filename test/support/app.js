import { join } from 'node:path';
import { createApp } from '../../src/app.js';
import { loadConfig } from '../../src/config.js';
import { tempFolder } from './temp.js';

/** The complete program with an own data folder. Closed when the test file ends. */
export async function testApp(t, env = {}) {
  const app = await createApp(loadConfig({ PORT: '0', DESKHAND_DATA: join(tempFolder(), 'data'), DESKHAND_HEADLESS: '1', ...env }));
  t.after(() => app.close());
  const { error } = app.logger;
  app.logger.error = (message, problem) => {
    if (problem && !app.quiet) console.error(message, problem);
    error.call(app.logger, message, problem);
  };

  /** Waits for a condition and fails with a clear message. */
  app.until = async (what, condition, limit = 15000) => {
    const end = Date.now() + limit;
    for (;;) {
      const result = await condition();
      if (result) return result;
      if (Date.now() > end) throw new Error(`Waited too long for: ${what}`);
      await new Promise((done) => setTimeout(done, 15));
    }
  };
  app.question = () => app.until('a question', () => app.store.approvals.pending()[0]);
  app.ended = (id, limit) => app.until(`end of job ${id}`, () => {
    const job = app.store.jobs.get(id);
    return job.ended_at && app.engine.currentJobId !== id ? job : null;
  }, limit);
  /** Runs steps as a playbook job. */
  app.play = (steps, values = {}, more = {}) => app.engine.add({ kind: 'playbook', title: 'Test', source: 'person', params: { steps, values }, ...more });
  /** Runs one step to its end. `answer` decides questions: true, false or a function. */
  app.one = async (tool, input, answer) => {
    const job = app.play([{ tool, input }]);
    const seen = [];
    while (!app.store.jobs.get(job.id).ended_at) {
      const open = app.store.approvals.pending()[0];
      if (open) {
        if (answer === undefined) throw new Error(`Unexpected question: ${open.title} ${JSON.stringify(open.details)}`);
        seen.push(open);
        app.approvals.decide(open.id, typeof answer === 'function' ? await answer(open) : { approve: answer });
      }
      await new Promise((done) => setTimeout(done, 10));
    }
    await app.ended(job.id);
    return { ...app.store.steps.forJob(job.id)[0], questions: seen };
  };
  return app;
}
