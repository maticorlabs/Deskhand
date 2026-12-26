import { AppError, InputError, notFound } from '../errors.js';
import { check } from './schema.js';
import { NAME, builtIn, namesIn } from './templates.js';

const VALUE_LIMIT = 20_000;
const nameText = (more = {}) => ({ type: 'string', trim: true, minLength: 1, maxLength: 80, ...more });

export const PLAYBOOK = {
  type: 'object', required: ['name', 'steps'],
  properties: {
    name: nameText(),
    description: { type: 'string', trim: true, maxLength: 1000, default: '' },
    params: { type: 'array', maxItems: 30, default: [], items: {
      type: 'object', required: ['name'],
      properties: {
        name: { type: 'string', pattern: NAME, patternHint: 'may have small letters, digits and _ and must start with a letter.' },
        label: { type: 'string', trim: true, maxLength: 80, default: '' },
        type: { type: 'string', enum: ['text', 'long', 'number', 'date', 'choice'], default: 'text' },
        required: { type: 'boolean', default: true },
        default: { type: 'string', maxLength: VALUE_LIMIT, default: '' },
        options: { type: 'array', maxItems: 50, default: [], items: nameText({ maxLength: 200 }) },
      } } },
    steps: { type: 'array', minItems: 1, maxItems: 100, items: {
      type: 'object', required: ['tool'],
      properties: {
        tool: { type: 'string', maxLength: 60 },
        title: { type: 'string', trim: true, maxLength: 200, default: '' },
        input: { type: 'object', additionalProperties: { type: 'any' }, default: {} },
        save_as: { type: 'string', pattern: `^$|${NAME}`, patternHint: 'may have small letters, digits and _ and must start with a letter.', default: '' },
        on_error: { type: 'string', enum: ['stop', 'continue'], default: 'stop' },
      } } },
  },
};

const isDate = (text) => /^\d{4}-\d{2}-\d{2}$/.test(text) && !Number.isNaN(Date.parse(`${text}T00:00:00Z`)) && new Date(`${text}T00:00:00Z`).toISOString().startsWith(text);

function checkValue(param, value) {
  const label = param.label || param.name;
  const fail = (text) => { throw new InputError(`${label} ${text}`, `values.${param.name}`); };
  if (value === '') return param.required ? fail('is missing.') : '';
  if (value.length > VALUE_LIMIT) fail('is too long.');
  if (param.type === 'number' && !/^-?\d+(\.\d+)?$/.test(value.trim())) fail('must be a number.');
  if (param.type === 'date' && !isDate(value.trim())) fail('must be a date like 2026-12-31.');
  if (param.type === 'choice' && !param.options.includes(value)) fail(`must be one of: ${param.options.join(', ')}.`);
  return ['number', 'date'].includes(param.type) ? value.trim() : value;
}

/** Checks the input of a step as far as possible: fields with {{places}} are known only when it runs. */
function checkInput(schema, input) {
  const rest = { ...input };
  const required = new Set(schema.required ?? []);
  for (const [key, value] of Object.entries(input)) {
    if (!Object.hasOwn(schema.properties, key)) throw new InputError(`"${key.slice(0, 60)}" is not a known field.`, key);
    if (namesIn([key, value]).size) { delete rest[key]; required.delete(key); }
  }
  check({ ...schema, required: [...required] }, rest);
}

/**
 * Saved lists of steps with parameters. Normally the person is the author, so reading and opening pages needs no question.
 * A playbook from a file or from a job of Claude has another author: it and its copies stay `unchecked` until the person has saved them in the editor,
 * and the executor treats their steps as strictly as steps of Claude.
 */
export class Playbooks {
  constructor({ store, tools, engine }) { Object.assign(this, { store, tools, engine }); }

  get(id) {
    const playbook = this.store.playbooks.get(id);
    if (!playbook) throw notFound('The playbook');
    return playbook;
  }

  /** Returns a clean copy or says which step is wrong and why. */
  validate(input) {
    const playbook = check(PLAYBOOK, input);
    const known = new Set(Object.keys(builtIn()));
    for (const param of playbook.params) {
      if (known.has(param.name)) throw new InputError(`There are two values named "${param.name}", or the name is reserved.`, 'params');
      known.add(param.name);
      if (param.type === 'choice' && !param.options.length) throw new InputError(`The value "${param.name}" needs entries to choose from.`, 'params');
      if (param.default) checkValue(param, param.default);
    }
    for (const [index, step] of playbook.steps.entries()) {
      const tool = this.tools.get(step.tool);
      const fail = (text) => { throw new InputError(`Step ${index + 1} "${step.title || tool?.title || step.tool}": ${text}`, `steps[${index}]`); };
      if (!tool) fail(`There is no step of the kind "${step.tool}".`);
      for (const name of namesIn([step.input, Object.keys(step.input)])) {
        if (known.has(name)) continue;
        fail(name.startsWith('steps.') ? `It uses the result "${name.slice(6)}", but no earlier step saves one with this name.` : `It uses the value "${name}", which the playbook does not have.`);
      }
      try { checkInput(tool.schema, step.input); } catch (error) {
        if (!(error instanceof InputError)) throw error;
        fail(error.message);
      }
      if (step.save_as) known.add(`steps.${step.save_as}`);
    }
    return playbook;
  }

  /** Saving in the editor makes the person the author, so the mark `unchecked` goes away. */
  save(input, id, { unchecked = 0 } = {}) {
    if (id) this.get(id);
    const playbook = this.validate(input);
    const same = this.store.playbooks.byName(playbook.name);
    if (same && same.id !== id) throw new AppError(409, 'name_taken', `There already is a playbook named "${playbook.name}".`, 'name');
    return id ? this.store.playbooks.update(id, { ...playbook, unchecked: 0 }) : this.store.playbooks.create({ ...playbook, unchecked });
  }

  remove(id) {
    this.get(id);
    this.store.playbooks.remove(id);
  }

  #freeName(name) {
    const base = name.slice(0, 70);
    let wanted = name;
    for (let i = 2; this.store.playbooks.byName(wanted); i++) wanted = `${base} (${i})`;
    return wanted;
  }

  duplicate(id) {
    const { name, description, params, steps, unchecked } = this.get(id);
    return this.store.playbooks.create({ name: this.#freeName(name), description, params, steps, unchecked });
  }

  export(id) {
    const { name, description, params, steps } = this.get(id);
    return { format: 'deskhand-playbook', version: 1, name, description, params, steps };
  }

  import(data) {
    if (data?.format !== 'deskhand-playbook') throw new InputError('This is not a playbook file of Deskhand.', 'file');
    if (data.version !== 1) throw new InputError('The file was made by a newer version of Deskhand.', 'file');
    const { format: _, version: __, ...playbook } = data;
    const clean = this.validate(playbook);
    return this.store.playbooks.create({ ...clean, name: this.#freeName(clean.name), unchecked: 1 });
  }

  /** Complete and correct values for a run. */
  values(playbook, given = {}) {
    for (const name of Object.keys(given)) if (!playbook.params.some((param) => param.name === name)) throw new InputError(`The playbook has no value "${name.slice(0, 60)}".`, 'values');
    return Object.fromEntries(playbook.params.map((param) => {
      const value = given[param.name] ?? param.default;
      if (typeof value !== 'string') throw new InputError(`${param.label || param.name} must be text.`, `values.${param.name}`);
      return [param.name, checkValue(param, value)];
    }));
  }

  /** Queues a run. The job keeps its own copy, so later changes of the playbook do not affect it. */
  run(id, given, { source = 'person', scheduleId = null } = {}) {
    const playbook = this.get(id);
    this.validate({ name: playbook.name, description: playbook.description, params: playbook.params, steps: playbook.steps });
    const values = this.values(playbook, given);
    return this.engine.add({ kind: 'playbook', title: playbook.name, source, playbook_id: id, schedule_id: scheduleId, params: { steps: playbook.steps, values, unchecked: playbook.unchecked === 1 } });
  }

  /** Makes a playbook of the successful steps of a job that was planned by Claude. */
  fromJob(jobId, name) {
    const job = this.store.jobs.get(jobId);
    if (!job) throw notFound('The job');
    if (job.kind === 'playbook') throw new AppError(409, 'is_playbook', 'This job already was a playbook. Duplicate the playbook instead.');
    if (!job.ended_at) throw new AppError(409, 'job_running', 'The job has not ended yet.');
    const all = this.store.steps.forJob(jobId);
    const done = all.filter((step) => step.state === 'done');
    if (!done.length) throw new AppError(409, 'no_steps', 'The job has no successful steps.');
    // Window numbers are valid only once. The title finds the window again.
    const titles = new Map(all.flatMap((step) => [...(step.output ?? '').matchAll(/#(\d+) "([^"\n]+)"/g)].map((match) => [match[1], match[2]])));
    const steps = done.map((step, index) => {
      if (JSON.stringify(step.input).includes('[hidden: ')) throw new AppError(409, 'hidden_value', `Step ${index + 1} "${step.title}" contains a hidden value, so the job cannot be saved as a playbook.`);
      // Claude's texts are used as they are, but in a playbook these signs would be replaced by a value.
      if (namesIn(step.input).size) throw new AppError(409, 'places', `Step ${index + 1} "${step.title}" contains a text in double braces, which a playbook would replace by a value. The job cannot be saved as a playbook.`);
      const input = { ...step.input };
      const number = /^#?(\d+)$/.exec(input.window ?? '')?.[1];
      if (number && titles.has(number)) input.window = titles.get(number);
      return { tool: step.tool, title: step.title, input };
    });
    return this.save({ name: this.#freeName((name ?? job.title).trim().slice(0, 70) || 'Playbook'), description: job.goal ? `Made from the goal: ${job.goal}`.slice(0, 1000) : '', steps }, undefined, { unchecked: 1 });
  }
}
