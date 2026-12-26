import { createHash } from 'node:crypto';
import { AppError, notFound } from '../errors.js';

/** A short value that changes whenever anything about the step changes. */
export const fingerprint = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Questions to the person: may this step run, or please do something. */
export class Approvals {
  #waiting = new Map();

  constructor({ store, settings, events, redactor }) {
    Object.assign(this, { store, settings, events, redactor });
  }

  /** Asks and waits. Resolves with { state, answer }; an aborted signal rejects. */
  async ask({ job, step, kind, category, title, details = [], reason = '', warnings = [], ruleKey = null, mark }, signal) {
    signal.throwIfAborted();
    const minutes = this.settings.get('approvalMinutes');
    const row = this.store.transaction(() => {
      this.store.jobs.setState(job.id, 'waiting');
      this.store.steps.setState(step.id, 'waiting');
      return this.store.approvals.create({
        job_id: job.id, step_id: step.id, kind, category, rule_key: ruleKey, fingerprint: mark,
        ...this.redactor.cleanAll({ title, details, reason, warnings }),
        expires_at: new Date(Date.now() + minutes * 60000).toISOString(),
      });
    });
    let timer; let onAbort;
    const answer = new Promise((done, failed) => {
      this.#waiting.set(row.id, done);
      timer = setTimeout(() => this.#settle(row.id, 'expired'), minutes * 60000);
      onAbort = () => {
        this.store.approvals.decide(row.id, 'cancelled');
        failed(signal.reason);
      };
      signal.addEventListener('abort', onAbort, { once: true });
    });
    this.events.send('approval', { id: row.id, job_id: job.id });
    try {
      return await answer;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      this.#waiting.delete(row.id);
      if (!signal.aborted) {
        this.store.transaction(() => {
          this.store.jobs.setState(job.id, 'running');
          this.store.steps.setState(step.id, 'running');
        });
      }
      this.events.send('approval', { id: row.id, job_id: job.id });
    }
  }

  #settle(id, state, answer = null) {
    if (!this.store.approvals.decide(id, state, answer)) return false;
    this.#waiting.get(id)?.({ state, answer });
    return true;
  }

  /** The person's decision. `always` additionally makes a rule for the same step. */
  decide(id, { approve, always = false, scope = 'playbooks', answer = null }) {
    const row = this.store.approvals.get(id);
    if (!row) throw notFound('The question');
    if (always && approve && !row.rule_key) throw new AppError(400, 'no_rule', 'This step cannot be allowed permanently.', 'always');
    if (row.state !== 'pending' || !this.#waiting.has(id)) throw new AppError(409, 'decided', 'This question was already answered or is no longer open.');
    this.store.transaction(() => {
      if (always && approve) {
        this.store.rules.save({ rule_key: row.rule_key, scope, label: ruleLabel(row) });
        this.store.log.add('rule', `Always allowed: ${ruleLabel(row)}`, { job_id: row.job_id });
      }
      if (!this.#settle(id, approve ? 'approved' : 'denied', answer === null ? null : this.redactor.clean(answer))) {
        throw new AppError(409, 'decided', 'This question was already answered or is no longer open.');
      }
      if (row.kind === 'approval') this.store.log.add('decision', `${approve ? 'Approved' : 'Denied'}: ${row.title}`, { job_id: row.job_id, data: { approval: id } });
    });
    return this.store.approvals.get(id);
  }
}

const ruleLabel = (row) => [row.title.replace(/\?$/, ''), ...row.details.slice(0, 3).map((detail) => `${detail.label}: ${detail.value}`)].join(' - ').slice(0, 300);
