import { randomUUID } from 'node:crypto';
import { AppError, InputError, StepError } from '../errors.js';
import { fingerprint } from './approvals.js';
import { check } from './schema.js';
import { convert, fill, fillCode } from './templates.js';

/** Thrown by a tool when only the attempt shows that a step has an effect. Carries the judgement. */
export class NeedsApproval extends Error {
  constructor(judgement) {
    super(judgement.title);
    this.judgement = judgement;
  }
}

/** The playbook came from a file or from Claude, and the person has not saved it in the editor yet. */
const isUnchecked = (job) => job.kind === 'playbook' && job.params?.unchecked === true;

/** Ends waiting for `work` as soon as the signal fires, even if the tool ignores the signal. */
function untilStopped(work, signal) {
  return new Promise((done, failed) => {
    const stop = () => failed(signal.reason);
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    Promise.resolve(work).then(done, failed).finally(() => signal.removeEventListener('abort', stop));
  });
}

/**
 * The only way to run a step: check input, judge the risk, ask if needed, run, clean and store the result.
 * No other module calls a tool.
 */
export class Executor {
  constructor({ store, tools, approvals, events, redactor, logger, services }) {
    Object.assign(this, { store, tools, approvals, events, redactor, logger, services });
  }

  /**
   * `run` is { job, signal, values }. Never throws for a failed step; throws only when the job was stopped.
   * Returns the stored step plus { value, foreign, image } for the caller.
   */
  async step(run, { tool: name, input = {}, title, literal = false }) {
    run.signal.throwIfAborted();
    const tool = this.tools.get(name);
    let codeValues = {};
    let ready = input;
    let problem = null;
    try {
      if (!tool) throw new StepError(`There is no step named "${String(name).slice(0, 60)}".`);
      ({ input: ready, codeValues } = this.#prepare(tool, input, literal ? null : run.values ?? {}));
    } catch (error) { problem = error; }

    const step = this.store.steps.create({
      job_id: run.job.id, tool: tool?.name ?? String(name).slice(0, 60),
      title: this.redactor.clean((title || tool?.sentence?.(ready) || tool?.title || 'Unknown step').slice(0, 200)),
      input: this.redactor.cleanAll(Object.keys(codeValues).length ? { ...ready, values: codeValues } : ready),
    });
    this.#announce(step);
    if (problem) return this.#fail(run, step, problem);

    const ctx = {
      ...this.services, job: run.job, signal: run.signal, codeValues, grant: null,
      careful: run.job.kind !== 'playbook' || isUnchecked(run.job), chooser: isUnchecked(run.job) ? 'The unchecked playbook' : 'Claude',
      scheduled: run.job.source === 'schedule', state: run.state,
      pictureName: () => `${run.job.id}-${step.id}-${Date.now().toString(36)}.png`,
      askPerson: (question) => this.#askPerson(run, step, question),
    };
    try {
      return await this.#attempt(run, step, tool, ready, ctx);
    } catch (error) {
      if (run.signal.aborted) {
        this.#announce(this.store.steps.end(step.id, 'stopped', { error: 'Stopped by the person.' }));
        throw run.signal.reason;
      }
      if (error.foreign) this.#remember(run, tool);
      return this.#fail(run, step, error);
    }
  }

  /** Mails, files, windows and outputs that Claude has seen. From then on nothing may leave to a site unseen. */
  #remember(run, tool) {
    if (['Browser', 'Text'].includes(tool.group)) return;
    run.state ??= {};
    (run.state.private ??= new Set()).add(tool.group);
  }

  #prepare(tool, input, values) {
    if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new InputError('The step needs named fields.', 'input');
    // Texts of Claude are used as they are; only playbooks have {{places}}.
    if (!values) return { input: check(tool.schema, convert(tool.schema, input)), codeValues: {} };
    const code = {};
    let codeValues = {};
    const rest = { ...input };
    for (const field of tool.codeFields ?? []) {
      if (typeof rest[field] !== 'string') continue;
      const filled = fillCode(rest[field], values);
      code[field] = filled.code;
      codeValues = { ...codeValues, ...filled.values };
      delete rest[field];
    }
    const filled = convert(tool.schema, fill(rest, values));
    return { input: check(tool.schema, { ...filled, ...code }), codeValues };
  }

  async #attempt(run, step, tool, input, ctx) {
    let judgement = await untilStopped(tool.assess(input, ctx), run.signal);
    let decision = 'allowed';
    let changed = false;
    // Each round either runs the step or asks once. The limit only guards against a page that changes all the time.
    for (let round = 0; round < 6; round++) {
      if (judgement.level === 'refuse') {
        this.store.log.add('refused', this.redactor.clean(`Refused: ${judgement.reason}`), { job_id: run.job.id });
        return this.#finish(this.store.steps.end(step.id, 'refused', { decision: 'refused', ...this.redactor.cleanAll({ error: judgement.reason, hint: judgement.hint ?? null }) }));
      }
      const mark = fingerprint([tool.name, input, ctx.codeValues, judgement.category, judgement.details ?? [], judgement.facts ?? null]);
      if (judgement.level === 'ask') {
        const answer = this.#allowedByRule(run, judgement) ? { state: 'rule' } : await this.approvals.ask({
          job: run.job, step, kind: 'approval', category: judgement.category, title: judgement.title, details: judgement.details ?? [],
          reason: judgement.reason ?? '', ruleKey: isUnchecked(run.job) ? null : judgement.ruleKey ?? null, mark,
          warnings: [...(changed ? ['The content changed after the last answer. This is the new content.'] : []), ...(judgement.warnings ?? []),
            ...(isUnchecked(run.job) ? ['You have not checked this playbook yet. Somebody else or Claude has written this step.'] : [])],
        }, run.signal);
        if (answer.state === 'denied' || answer.state === 'expired') {
          return this.#finish(this.store.steps.end(step.id, 'denied', {
            decision: answer.state, error: answer.state === 'denied' ? 'The person did not allow this step.' : 'Nobody answered in time, so the step was not carried out.' }));
        }
        decision = answer.state;
        this.store.steps.setState(step.id, 'running', decision);
        this.#announce(step);
        if (!judgement.found) {
          // While the question was open the world may have changed: judge again and compare.
          const again = await untilStopped(tool.assess(input, ctx), run.signal);
          const now = fingerprint([tool.name, input, ctx.codeValues, again.category, again.details ?? [], again.facts ?? null]);
          if (again.level === 'refuse' || (again.level !== 'allow' && now !== mark)) { judgement = again; changed = true; continue; }
        }
      }
      ctx.grant = judgement.level === 'ask' ? { category: judgement.category, facts: judgement.facts ?? null } : null;
      try {
        run.signal.throwIfAborted();
        const result = await untilStopped(tool.run(input, ctx), run.signal);
        if (result?.foreign) this.#remember(run, tool);
        return this.#succeed(step, result, decision);
      } catch (error) {
        if (!(error instanceof NeedsApproval)) throw error;
        changed = judgement.level === 'ask';
        judgement = { ...error.judgement, level: error.judgement.level === 'refuse' ? 'refuse' : 'ask', found: true };
      }
    }
    throw new StepError('The content kept changing, so the step was not carried out.');
  }

  #allowedByRule(run, judgement) {
    // Permissions were given for steps of the person or of Claude, not for a playbook that nobody has checked.
    if (!judgement.ruleKey || isUnchecked(run.job)) return false;
    const rule = this.store.rules.byKey(judgement.ruleKey);
    if (!rule || (rule.scope === 'playbooks' && run.job.kind !== 'playbook')) return false;
    this.store.rules.used(rule.id);
    return true;
  }

  async #askPerson(run, step, { title, details = [], question = false }) {
    const { state, answer } = await this.approvals.ask({
      job: run.job, step, kind: 'person', category: question ? 'question' : 'person', title, details, mark: 'person',
      warnings: isUnchecked(run.job) ? ['You have not checked this playbook yet. Somebody else or Claude has written this text. Do not enter passwords or codes here.'] : [],
    }, run.signal);
    if (state !== 'approved') throw new StepError(state === 'expired' ? 'Nobody answered in time.' : 'The person did not want to continue here.');
    this.#announce(step);
    return answer ?? '';
  }

  #succeed(step, result, decision) {
    const { text = '', value = text, foreign = null, image = null, picture = null } = result ?? {};
    const stored = this.store.steps.end(step.id, 'done', { output: this.redactor.clean(text).slice(0, 100_000), picture, decision });
    return this.#finish(stored, { value: this.redactor.clean(String(value)), foreign, image });
  }

  #fail(run, step, error) {
    const expected = error instanceof StepError || error instanceof AppError;
    let message = error.message;
    if (!expected) {
      const id = randomUUID().slice(0, 8);
      this.logger.error(`Step ${step.id} (${step.tool}), error ${id}`, error);
      message = `An unexpected error happened (${id}). Details are in deskhand.log.`;
    }
    return this.#finish(this.store.steps.end(step.id, 'failed', this.redactor.cleanAll({ error: message, hint: error.hint ?? null, picture: error.picture ?? null })), { foreign: error.foreign ?? null });
  }

  #finish(step, extra = {}) {
    this.#announce(step);
    return { ...step, value: '', foreign: null, image: null, ...extra };
  }

  #announce(step) { this.events.send('step', { id: step.id, job_id: step.job_id }); }
}
