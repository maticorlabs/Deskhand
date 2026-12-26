import { AppError } from '../errors.js';
import { ForeignText } from '../security/foreign.js';
import { reportStep } from './report.js';

/**
 * Steps of the Claude desktop app. A step that takes long or waits for the person is fetched later.
 * `client` names the Claude program: a second one can neither end the job of the first nor see its results.
 */
export class Bridge {
  #session = null;

  constructor({ engine, store, tools, config }) { Object.assign(this, { engine, store, tools, config }); }

  #open(client, title) {
    const { job, run } = this.engine.openSession({ title });
    this.#session = { client, id: job.id, run, foreign: new ForeignText(), step: null };
    return this.#session;
  }

  /** The open job of this client or null. */
  #current(client) {
    const session = this.#session;
    if (!session || session.run.signal.aborted) return null;
    if (session.client !== client) throw new AppError(409, 'busy', 'Another Claude program is working with Deskhand. Try again when its job has ended.');
    return session;
  }

  async begin({ client, title }) {
    if (this.#current(client)) await this.end({ client, summary: 'A new job was started.' });
    const session = this.#open(client, title);
    return { job: session.id, rule: session.foreign.rule };
  }

  async step({ client, tool, input }) {
    let session = this.#current(client);
    if (!session) {
      const last = this.#session?.client === client ? this.store.jobs.get(this.#session.id) : null;
      // After "Resume" the person wants work to go on; after a stopped job only a new request counts.
      if (last?.state === 'stopped' && this.engine.resumedAt < Date.parse(last.ended_at)) {
        throw new AppError(409, 'stopped', 'The person stopped this job. Call deskhand_begin for a new one only if the person asks you to go on.');
      }
      session = this.#open(client, 'Work for the Claude desktop app');
    }
    if (session.step) throw new AppError(409, 'step_running', 'The last step is not finished yet. Fetch its result first.');
    const work = this.engine.sessionStep(session.id, { tool, input, literal: true });
    session.step = { tool, work: work.then((step) => ({ step }), (error) => ({ error })) };
    return this.result({ client });
  }

  /** Waits a while for the running step. */
  async result({ client }) {
    const session = this.#session;
    if (session?.client !== client || !session.step) throw new AppError(409, 'no_step', 'No step is running.');
    const running = session.step;
    let timer;
    const ended = await Promise.race([running.work, new Promise((done) => { timer = setTimeout(done, this.config.stepWait * 1000, null); })]);
    clearTimeout(timer);
    if (!ended) {
      const last = this.store.steps.last(session.id);
      return { finished: false, step: last?.seq ?? null, title: last?.title ?? '', waiting: last?.state === 'waiting' };
    }
    if (session.step === running) session.step = null;
    if (ended.error) return { finished: true, failed: true, text: session.run.signal.aborted ? 'The person stopped this job. Do not start again unless the person asks for it.' : 'The step could not be carried out.' };
    return { finished: true, step: ended.step.seq, rule: session.foreign.rule, ...reportStep(ended.step, this.tools.get(running.tool), session.foreign) };
  }

  async end({ client, summary }) {
    const session = this.#current(client);
    if (!session) throw new AppError(409, 'session_ended', 'No job is open.');
    if (session.step) throw new AppError(409, 'step_running', 'The last step is not finished yet. Fetch its result first.');
    this.#session = null;
    await this.engine.closeSession(session.id, summary);
    return { ended: true };
  }
}
