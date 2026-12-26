import { AppError, notFound } from '../errors.js';
import { builtIn } from './templates.js';

export class Stopped extends Error {
  constructor() { super('Stopped'); this.name = 'AbortError'; }
}

/** Runs jobs one after another, because mouse focus, keyboard and browser exist only once. */
export class Engine {
  #current = null;
  #runners = new Map();
  #closed = false;
  /** When the person last pressed "Resume". */
  resumedAt = 0;

  constructor({ store, executor, events, logger, redactor, onIdle = async () => {} }) {
    Object.assign(this, { store, executor, events, logger, redactor, onIdle });
    this.#runners.set('playbook', (run) => this.#playbook(run));
  }

  /** `work(run)` returns { summary } or throws. */
  setRunner(kind, work) { this.#runners.set(kind, work); }

  get halted() { return this.store.settings.get('halted', false); }
  get currentJobId() { return this.#current?.job.id ?? null; }

  #job(id) {
    const job = this.store.jobs.get(id);
    if (!job) throw notFound('The job');
    return job;
  }

  #checkOpen() {
    if (this.#closed) throw new AppError(503, 'closing', 'Deskhand is closing.');
    if (this.halted) throw new AppError(409, 'halted', 'Everything is stopped. Press "Resume" first.');
  }

  add(fields) {
    this.#checkOpen();
    const job = this.store.jobs.create({ ...fields, title: this.redactor.clean(fields.title).slice(0, 200), state: 'queued' });
    this.store.log.add('job', `Planned: ${job.title}`, { job_id: job.id });
    this.events.send('job', { id: job.id });
    setImmediate(() => this.#next());
    return job;
  }

  #next() {
    if (this.#current || this.#closed || this.halted) return;
    const job = this.store.jobs.live().find((candidate) => candidate.state === 'queued');
    if (job) this.#start(job);
  }

  #start(job) {
    const stop = new AbortController();
    const run = { job, signal: stop.signal, stop, values: {}, state: {} };
    this.#current = run;
    this.store.jobs.start(job.id);
    this.events.send('job', { id: job.id });
    run.finished = this.#work(run).catch((error) => this.logger.error(`Job ${job.id}`, error));
    return run;
  }

  async #work(run) {
    const { job } = run;
    let state = 'done'; let result = {};
    try {
      const runner = this.#runners.get(job.kind);
      if (!runner) throw new AppError(501, 'no_runner', 'This kind of job cannot be run.');
      result = await runner(run) ?? {};
      if (result.failed) state = 'failed';
    } catch (error) {
      if (run.signal.aborted) {
        state = run.endState ?? 'stopped';
        result = { summary: run.endSummary ?? null, error: state === 'stopped' ? 'Stopped by the person.' : null };
      } else {
        state = 'failed';
        if (!(error instanceof AppError)) this.logger.error(`Job ${job.id}`, error);
        result = { error: error instanceof AppError ? error.message : 'An unexpected error happened. Details are in deskhand.log.' };
      }
    }
    this.store.jobs.end(job.id, state, this.redactor.cleanAll({ summary: result.summary ?? null, error: result.error ?? null }));
    this.store.log.add('job', `${{ done: 'Finished', failed: 'Failed', stopped: 'Stopped' }[state]}: ${job.title}`, { job_id: job.id });
    if (this.#current === run) this.#current = null;
    this.events.send('job', { id: job.id });
    if (!this.store.jobs.live().length) await this.onIdle().catch((error) => this.logger.error('After the last job', error));
    setImmediate(() => this.#next());
  }

  /** Steps one after another. A failed step ends the job unless the step says "continue". */
  async #playbook(run) {
    const { steps, values } = run.job.params;
    run.values = { ...builtIn(), ...values };
    let failures = 0;
    for (const [index, step] of steps.entries()) {
      const done = await this.executor.step(run, step);
      if (step.save_as) run.values[`steps.${step.save_as}`] = done.value;
      if (done.state === 'done') continue;
      failures++;
      if (step.on_error !== 'continue') return { failed: true, error: `Step ${index + 1} "${done.title}": ${done.error}` };
    }
    const count = steps.length - failures;
    return { summary: failures ? `${count} of ${steps.length} steps done, ${failures} did not work.` : `All ${steps.length} steps done.` };
  }

  /** A session of the Claude desktop app: it holds the PC until it is ended or idle for too long. */
  openSession({ title, idleMs = 600_000 }) {
    this.#checkOpen();
    if (this.#current) throw new AppError(409, 'busy', `Deskhand is busy with "${this.#current.job.title}". Try again when that job has ended.`);
    const job = this.store.jobs.create({ kind: 'claude', title: this.redactor.clean(title).slice(0, 200), source: 'claude', state: 'queued' });
    const run = this.#startSession(job, idleMs);
    this.store.log.add('job', `Claude desktop app started: ${job.title}`, { job_id: job.id });
    return { job: this.store.jobs.get(job.id), run };
  }

  #startSession(job, idleMs) {
    this.#runners.set('claude', (run) => new Promise((_, failed) => {
      run.signal.addEventListener('abort', () => failed(run.signal.reason), { once: true });
    }));
    const run = this.#start(job);
    run.idleMs = idleMs;
    run.signal.addEventListener('abort', () => clearTimeout(run.idle), { once: true });
    this.#rest(run);
    return run;
  }

  #rest(run) {
    clearTimeout(run.idle);
    run.idle = setTimeout(() => this.closeSession(run.job.id, 'Closed because no further step came.'), run.idleMs);
    run.idle.unref();
  }

  /** One step of a session. Only one at a time. */
  sessionStep(jobId, step) {
    const run = this.#session(jobId);
    if (run.busy) throw new AppError(409, 'step_running', 'The last step is not finished yet.');
    run.busy = true;
    clearTimeout(run.idle);
    run.values = {};
    const work = this.executor.step(run, step).finally(() => { run.busy = false; if (!run.signal.aborted) this.#rest(run); });
    work.catch(() => {});
    return work;
  }

  #session(jobId) {
    const run = this.#current;
    if (!run || run.job.id !== jobId || run.job.kind !== 'claude' || run.signal.aborted) throw new AppError(409, 'session_ended', 'This job has ended. Start a new one.');
    return run;
  }

  closeSession(jobId, summary) {
    const run = this.#session(jobId);
    clearTimeout(run.idle);
    run.endState = 'done';
    run.endSummary = summary;
    run.stop.abort(new Stopped());
    return run.finished;
  }

  async stop(jobId) {
    const job = this.#job(jobId);
    if (this.#current?.job.id === jobId) {
      this.#current.stop.abort(new Stopped());
      await this.#current?.finished;
    } else if (job.state === 'queued') {
      this.store.jobs.end(jobId, 'stopped', { error: 'Stopped by the person before it started.' });
      this.events.send('job', { id: jobId });
    }
    return this.store.jobs.get(jobId);
  }

  /** Emergency stop: nothing runs or starts until resume(). */
  async stopAll() {
    this.store.settings.set('halted', true);
    for (const job of this.store.jobs.live()) {
      if (job.state === 'queued') this.store.jobs.end(job.id, 'stopped', { error: 'Stopped by the person before it started.' });
    }
    const run = this.#current;
    run?.stop.abort(new Stopped());
    this.store.log.add('stop', 'Everything was stopped.');
    this.events.send('state');
    await run?.finished;
  }

  resume() {
    this.store.settings.set('halted', false);
    this.resumedAt = Date.now();
    this.store.log.add('stop', 'Work was resumed.');
    this.events.send('state');
    setImmediate(() => this.#next());
  }

  async close() {
    this.#closed = true;
    const run = this.#current;
    if (run) {
      clearTimeout(run.idle);
      run.stop.abort(new Stopped());
      await run.finished;
    }
  }
}
