import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { KINDS } from '../browser/match.js';
import { VERSION } from '../config.js';
import { AppError, notFound } from '../errors.js';
import { PLAYBOOK } from '../core/playbooks.js';
import { PROFILE } from '../core/profiles.js';
import { SCHEDULE } from '../core/scheduler.js';
import { toJsonSchema } from '../core/schema.js';
import { SETTINGS } from '../core/settings.js';
import { MAIL_ACCOUNT } from '../mail/accounts.js';

const MAIN = join(import.meta.dirname, '..', 'main.js');
const object = (properties, required = []) => ({ type: 'object', required, properties });
const text = (maxLength, more = {}) => ({ type: 'string', maxLength, ...more });
const values = { type: 'object', default: {}, maxProperties: 30, additionalProperties: text(20000) };
const STATES = ['', 'queued', 'running', 'waiting', 'done', 'failed', 'stopped', 'interrupted'];
const CREDENTIAL = { name: text(60, { trim: true, minLength: 1 }), target: text(2000, { trim: true, minLength: 1 }), username: text(200, { minLength: 1 }), secret: text(500, { minLength: 4 }) };
const client = text(60, { minLength: 8 });
const anything = { type: 'object', additionalProperties: { type: 'any' } };
/** The body goes on to a module that checks it itself; unknown fields are refused there. */
const passOn = (schema) => ({ ...schema, properties: Object.fromEntries(Object.entries(schema.properties).map(([key, { default: _, ...part }]) => [key, part])), required: [] });

const jobView = ({ params, ...job }) => ({ ...job, values: params.values ?? {}, step_count: params.steps?.length ?? null });

/** Every address of the interface: [method, path, { body, query, open, roles, status }, handler]. */
export function createRoutes(app) {
  const { store, settings, planner, bridge, vault, playbooks, scheduler, profiles, engine, approvals, mailAccounts, access, config, tools } = app;
  const log = (message, data) => store.log.add('settings', message, { data });
  const job = (id) => store.jobs.get(id) ?? (() => { throw notFound('The job'); })();
  const known = (table, id, what) => table.get(id) ?? (() => { throw notFound(what); })();
  const complete = (id) => ({ job: jobView(job(id)), steps: store.steps.forJob(id), approvals: store.approvals.forJob(id).map(approvalView) });

  return [
    ['GET', '/health', { open: true }, () => ({ name: 'Deskhand', version: VERSION, ok: true })],
    ['POST', '/session', { open: true, body: object({ code: text(100, { minLength: 1 }) }, ['code']) }, ({ body }) => {
      const token = access.exchange(body.code);
      if (!token) throw new AppError(401, 'code', 'This link was already used or is too old. Open Deskhand with start.cmd again.');
      // Every program of this Windows user could do this, so the person must be able to see it.
      store.log.add('access', 'A page was unlocked.');
      return { token };
    }],
    ['DELETE', '/session', {}, ({ request }) => access.lock(request.headers.authorization)],
    ['POST', '/session/code', { roles: ['bridge'] }, () => ({ code: access.createCode() })],
    ['POST', '/shutdown', { roles: ['bridge', 'page'] }, () => { setTimeout(() => app.onShutdown?.(), 50); }],
    ['GET', '/events', { stream: true }, null],

    ['GET', '/state', {}, () => ({
      version: VERSION, halted: engine.halted, current: engine.currentJobId ? jobView(job(engine.currentJobId)) : null, pending: store.approvals.pending().map(approvalView),
      waiting_jobs: store.jobs.live().filter((item) => item.state === 'queued').map(jobView),
      guide: { done: settings.get('guideDone'), profile: profiles.list().length > 0, mail: mailAccounts.list().length > 0, key: planner.hasKey, job: store.jobs.search({ limit: 1 }).length > 0 },
    })],
    ['GET', '/catalogue', {}, () => ({
      tools: tools.list().map(({ name, group, title, description, schema, codeFields = [] }) => ({ name, group, title, description, schema: toJsonSchema(schema), code_fields: codeFields })),
      kinds: KINDS.map(({ key, title }) => ({ key, title })), files: config.paths.files,
    })],

    ['GET', '/jobs', { query: { text: text(200, { default: '' }), state: { type: 'string', enum: STATES, default: '' }, before: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 } } },
      ({ query }) => ({ jobs: store.jobs.search(query).map(jobView) })],
    ['POST', '/jobs', { status: 201, body: object({ goal: text(8000, { trim: true, minLength: 3 }) }, ['goal']) }, ({ body }) => {
      if (!planner.hasKey) throw new AppError(409, 'no_key', 'Goals in plain words need an API key of Anthropic. Add it under Settings, or use playbooks or the Claude desktop app.');
      return jobView(engine.add({ kind: 'goal', title: body.goal.split('\n')[0], goal: body.goal, source: 'person' }));
    }],
    ['GET', '/jobs/:id', {}, ({ params: [id] }) => complete(id)],
    ['GET', '/jobs/:id/export', {}, ({ params: [id] }) => ({ format: 'deskhand-job', version: 1, exported_at: new Date().toISOString(), ...complete(id) })],
    ['POST', '/jobs/:id/stop', {}, async ({ params: [id] }) => jobView(await engine.stop(id))],
    ['POST', '/jobs/:id/playbook', { status: 201, body: object({ name: text(80, { trim: true, minLength: 1 }) }) }, ({ params: [id], body }) => playbooks.fromJob(id, body.name)],
    ['DELETE', '/jobs/:id', {}, ({ params: [id] }) => {
      const steps = (job(id), store.steps.forJob(id));
      if (!store.jobs.remove(id)) throw new AppError(409, 'job_running', 'The job is still running. Stop it first.');
      for (const { picture } of steps) if (picture) rmSync(join(config.paths.pictures, picture), { force: true });
    }],
    ['GET', '/pictures/:name', {}, ({ params: [name] }) => {
      if (!/^\d+-\d+-[a-z0-9]+\.png$/.test(name)) throw notFound('The picture');
      try { return { file: readFileSync(join(config.paths.pictures, name)), type: 'image/png' }; } catch { throw notFound('The picture'); }
    }],

    ['POST', '/approvals/:id', { body: object({ approve: { type: 'boolean' }, always: { type: 'boolean', default: false }, scope: { type: 'string', enum: ['playbooks', 'all'], default: 'playbooks' }, answer: text(20000, { nullable: true, default: null }) }, ['approve']) },
      ({ params: [id], body }) => approvalView(approvals.decide(id, body))],
    ['GET', '/rules', {}, () => ({ rules: store.rules.list().map(({ rule_key: _, ...rule }) => rule) })],
    ['DELETE', '/rules/:id', {}, ({ params: [id] }) => {
      const rule = store.rules.list().find((item) => item.id === id);
      if (!rule) throw notFound('The permission');
      store.rules.remove(id);
      log(`Permission removed: ${rule.label}`);
    }],

    ['GET', '/playbooks', {}, () => ({ playbooks: store.playbooks.list() })],
    ['POST', '/playbooks', { status: 201, body: passOn(PLAYBOOK) }, ({ body }) => { const made = playbooks.save(body); log(`Playbook created: ${made.name}`); return made; }],
    ['POST', '/playbooks/import', { status: 201, body: anything }, ({ body }) => { const made = playbooks.import(body); log(`Playbook imported: ${made.name}`); return made; }],
    ['GET', '/playbooks/:id', {}, ({ params: [id] }) => playbooks.get(id)],
    ['PUT', '/playbooks/:id', { body: passOn(PLAYBOOK) }, ({ params: [id], body }) => { const saved = playbooks.save(body, id); log(`Playbook changed: ${saved.name}`); return saved; }],
    ['DELETE', '/playbooks/:id', {}, ({ params: [id] }) => { const { name } = playbooks.get(id); playbooks.remove(id); log(`Playbook deleted: ${name}`); }],
    ['GET', '/playbooks/:id/export', {}, ({ params: [id] }) => playbooks.export(id)],
    ['POST', '/playbooks/:id/duplicate', { status: 201 }, ({ params: [id] }) => playbooks.duplicate(id)],
    ['POST', '/playbooks/:id/run', { status: 201, body: object({ values }) }, ({ params: [id], body }) => jobView(playbooks.run(id, body.values))],

    ['GET', '/schedules', {}, () => ({ schedules: scheduler.list() })],
    ['POST', '/schedules', { status: 201, body: passOn(SCHEDULE) }, ({ body }) => { const made = scheduler.save(body); log(`Schedule created: ${made.playbook_name}`); return made; }],
    ['PUT', '/schedules/:id', { body: passOn(SCHEDULE) }, ({ params: [id], body }) => { const saved = scheduler.save(body, id); log(`Schedule changed: ${saved.playbook_name}`); return saved; }],
    ['POST', '/schedules/:id/active', { body: object({ active: { type: 'boolean' } }, ['active']) }, ({ params: [id], body }) => { const saved = scheduler.setActive(id, body.active); log(`Schedule ${body.active ? 'switched on' : 'paused'}: ${saved.playbook_name}`); return saved; }],
    ['DELETE', '/schedules/:id', {}, ({ params: [id] }) => { const { playbook_name: name } = known(store.schedules, id, 'The schedule'); scheduler.remove(id); log(`Schedule deleted: ${name}`); }],

    ['GET', '/profiles', {}, () => ({ profiles: profiles.list() })],
    ['POST', '/profiles', { status: 201, body: passOn(PROFILE) }, ({ body }) => { const made = profiles.save(body); log(`Form data created: ${made.name}`); return made; }],
    ['PUT', '/profiles/:id', { body: passOn(PROFILE) }, ({ params: [id], body }) => { const saved = profiles.save(body, id); log(`Form data changed: ${saved.name}`); return saved; }],
    ['DELETE', '/profiles/:id', {}, ({ params: [id] }) => { const { name } = known(store.profiles, id, 'The form data'); profiles.remove(id); log(`Form data deleted: ${name}`); }],

    ['GET', '/credentials', {}, () => ({ credentials: vault.list().filter((item) => item.kind === 'site') })],
    ['POST', '/credentials', { status: 201, body: object(CREDENTIAL, ['name', 'target', 'username', 'secret']) }, async ({ body }) => { const made = await vault.save({ ...body, kind: 'site' }); log(`Credential created: ${made.name} for ${made.target}`); return made; }],
    ['PUT', '/credentials/:id', { body: object(CREDENTIAL, ['name', 'target']) }, async ({ params: [id], body }) => {
      if (known(store.credentials, id, 'The credential').kind !== 'site') throw notFound('The credential');
      const saved = await vault.save({ ...body, id, kind: 'site' });
      log(`Credential changed: ${saved.name} for ${saved.target}`);
      return saved;
    }],
    ['DELETE', '/credentials/:id', {}, ({ params: [id] }) => { const { name } = known(store.credentials, id, 'The credential'); vault.remove(id); log(`Credential deleted: ${name}`); }],

    ['GET', '/mail-accounts', {}, () => ({ accounts: mailAccounts.list() })],
    ['POST', '/mail-accounts', { status: 201, body: passOn(MAIL_ACCOUNT) }, async ({ body }) => { const made = await mailAccounts.save(body); log(`Mail account created: ${made.name}`); return made; }],
    ['PUT', '/mail-accounts/:id', { body: passOn(MAIL_ACCOUNT) }, async ({ params: [id], body }) => { const saved = await mailAccounts.save(body, id); log(`Mail account changed: ${saved.name}`); return saved; }],
    ['POST', '/mail-accounts/:id/test', {}, async ({ params: [id] }) => { await app.mail.test(mailAccounts.find(known(store.mailAccounts, id, 'The mail account').name), AbortSignal.timeout(50_000)); return { ok: true }; }],
    ['DELETE', '/mail-accounts/:id', {}, ({ params: [id] }) => { const { name } = known(store.mailAccounts, id, 'The mail account'); mailAccounts.remove(id); log(`Mail account deleted: ${name}`); }],

    ['GET', '/settings', {}, () => ({ ...settings.all(), has_key: planner.hasKey, files: config.paths.files, desktop: { command: process.execPath, args: [MAIN, 'mcp'] } })],
    ['PUT', '/settings', { body: passOn(SETTINGS) }, ({ body }) => {
      const before = settings.all(); const after = settings.change(body);
      const changed = Object.keys(after).filter((key) => key !== 'guideDone' && JSON.stringify(before[key]) !== JSON.stringify(after[key]));
      if (changed.length) log(`Settings changed: ${changed.join(', ')}`, Object.fromEntries(changed.map((key) => [key, after[key]])));
      return after;
    }],
    ['PUT', '/settings/key', { body: object({ key: text(300, { trim: true, minLength: 20, pattern: '^[\\x21-\\x7e]+$', patternHint: 'does not look like an API key.' }) }, ['key']) }, async ({ body }) => { await planner.saveKey(body.key); log('API key saved.'); return { has_key: true }; }],
    ['DELETE', '/settings/key', {}, () => { planner.removeKey(); log('API key removed.'); }],
    ['POST', '/settings/key/test', {}, async () => { await planner.test(); return { ok: true }; }],

    ['POST', '/bridge/begin', { roles: ['bridge'], body: object({ client, title: text(200, { trim: true, minLength: 1 }) }, ['client', 'title']) }, ({ body }) => bridge.begin(body)],
    ['POST', '/bridge/step', { roles: ['bridge'], body: object({ client, tool: text(60), input: anything }, ['client', 'tool', 'input']) }, ({ body }) => bridge.step(body)],
    ['POST', '/bridge/result', { roles: ['bridge'], body: object({ client }, ['client']) }, ({ body }) => bridge.result(body)],
    ['POST', '/bridge/end', { roles: ['bridge'], body: object({ client, summary: text(4000, { trim: true, minLength: 1 }) }, ['client', 'summary']) }, ({ body }) => bridge.end(body)],

    ['GET', '/log', { query: { text: text(200, { default: '' }), type: text(20, { default: '' }), before: { type: 'integer', minimum: 1 }, limit: { type: 'integer', minimum: 1, maximum: 200, default: 100 } } }, ({ query }) => ({ entries: store.log.search(query) })],
    ['POST', '/stop', { roles: ['page', 'bridge'] }, async () => { await engine.stopAll(); return { halted: true }; }],
    ['POST', '/resume', {}, () => { engine.resume(); return { halted: false }; }],
  ];
}

const approvalView = ({ rule_key: rule, fingerprint: _, ...approval }) => ({ ...approval, can_always: Boolean(rule) });
