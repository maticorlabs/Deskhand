import { AppError, InputError, notFound } from '../errors.js';
import { check } from './schema.js';

const MINUTE = 60_000;
/** A repeated run that is late by more than this is skipped, for example after the PC was off. */
export const LATE_LIMIT = 60 * MINUTE;

export const SCHEDULE = {
  type: 'object', required: ['playbook_id', 'kind'],
  properties: {
    playbook_id: { type: 'integer', minimum: 1 },
    values: { type: 'object', default: {}, maxProperties: 30, additionalProperties: { type: 'string', maxLength: 20000 } },
    kind: { type: 'string', enum: ['once', 'daily', 'weekdays', 'interval'] },
    at: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$', patternHint: 'must be date and time.' },
    time: { type: 'string', pattern: '^([01]\\d|2[0-3]):[0-5]\\d$', patternHint: 'must be a time like 08:30.' },
    minutes: { type: 'integer', minimum: 5, maximum: 10080 },
    active: { type: 'boolean', default: true },
  },
};

/** Date and time on the clock of this PC. An hour that is skipped in spring moves forward, a doubled one counts once. */
function local(text) {
  const [year, month, day, hour, minute] = text.split(/[-T:]/).map(Number);
  const date = new Date(year, month - 1, day, hour, minute);
  return date.getMonth() === month - 1 && date.getDate() === day ? date : null;
}

/** The next run after `after`, or null. `last` is the planned time of the run before. */
export function nextRun({ kind, at, time, minutes }, after, last = null) {
  if (kind === 'once') {
    const date = local(at);
    return !last && date ? date : null;
  }
  if (kind === 'interval') {
    const step = minutes * MINUTE;
    const start = last ?? after;
    return new Date(start.getTime() + step * Math.max(1, Math.floor((after - start) / step) + 1));
  }
  const [hour, minute] = time.split(':').map(Number);
  for (let day = 0; day < 9; day++) {
    const date = new Date(after.getFullYear(), after.getMonth(), after.getDate() + day, hour, minute);
    if (date <= after || (kind === 'weekdays' && [0, 6].includes(date.getDay()))) continue;
    if (last && date.toDateString() === last.toDateString()) continue;
    return date;
  }
  return null;
}

/** Starts playbooks at planned times while Deskhand is running. */
export class Scheduler {
  #timer = null;

  constructor({ store, playbooks, engine, events, logger, clock = () => new Date() }) {
    Object.assign(this, { store, playbooks, engine, events, logger, clock });
  }

  list() { return this.store.schedules.list(); }

  save(input, id) {
    const { values, ...plan } = check(SCHEDULE, input);
    if (id && !this.store.schedules.get(id)) throw notFound('The schedule');
    const needed = { once: 'at', daily: 'time', weekdays: 'time', interval: 'minutes' }[plan.kind];
    if (plan[needed] === undefined) throw new InputError({ at: 'Date and time are missing.', time: 'The time is missing.', minutes: 'The number of minutes is missing.' }[needed], needed);
    const params = this.playbooks.values(this.playbooks.get(plan.playbook_id), values);
    const now = this.clock();
    const next = nextRun(plan, now);
    if (!next) throw new InputError('This date does not exist.', 'at');
    if (plan.kind === 'once' && plan.active && next <= now) throw new InputError('This time is already over.', 'at');
    const row = { playbook_id: plan.playbook_id, params, kind: plan.kind, [needed]: plan[needed], active: plan.active, next_run_at: plan.active ? next.toISOString() : null };
    const saved = id ? this.store.schedules.update(id, row) : this.store.schedules.create(row);
    this.events.send('schedule', { id: saved.id });
    return saved;
  }

  setActive(id, active) {
    const old = this.store.schedules.get(id);
    if (!old) throw notFound('The schedule');
    return this.save({ playbook_id: old.playbook_id, values: old.params, kind: old.kind, active, ...(old.at ? { at: old.at } : {}), ...(old.time ? { time: old.time } : {}), ...(old.minutes ? { minutes: old.minutes } : {}) }, id);
  }

  remove(id) {
    if (!this.store.schedules.remove(id)) throw notFound('The schedule');
    this.events.send('schedule', { id });
  }

  start(every = 15_000) {
    this.tick();
    this.#timer = setInterval(() => this.tick(), every);
    this.#timer.unref();
  }

  close() { clearInterval(this.#timer); }

  /** Starts what is due. Every due time is claimed in the database first, so it can never start twice. */
  tick() {
    if (this.engine.halted) return; // after "Resume" everything due starts once
    const now = this.clock();
    for (const schedule of this.store.schedules.due(now.toISOString())) {
      try { this.#start(schedule, now); } catch (error) { this.logger.error(`Schedule ${schedule.id}`, error); }
    }
  }

  #start(schedule, now) {
    const planned = new Date(schedule.next_run_at);
    const next = nextRun(schedule, now, planned);
    if (!this.store.schedules.claim(schedule.id, schedule.next_run_at, next?.toISOString() ?? null, Boolean(next))) return;
    this.events.send('schedule', { id: schedule.id });
    const note = (text) => this.store.log.add('schedule', `"${schedule.playbook_name}" ${text}`);
    if (schedule.kind !== 'once' && now - planned > LATE_LIMIT) return void note(`was skipped, because Deskhand was not running at the planned time (${planned.toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}).`);
    if (this.store.jobs.liveForSchedule(schedule.id)) return void note('was skipped, because the run before has not ended.');
    try {
      this.playbooks.run(schedule.playbook_id, schedule.params, { source: 'schedule', scheduleId: schedule.id });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      note(`could not be started: ${error.message}`);
    }
  }
}
