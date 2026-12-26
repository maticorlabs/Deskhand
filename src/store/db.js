import { DatabaseSync } from 'node:sqlite';
import { existsSync, rmSync } from 'node:fs';
import { AppError } from '../errors.js';
import { MIGRATIONS } from './schema.js';

const now = () => new Date().toISOString();
const LIVE = "('queued','running','waiting')";

/** The only module that knows SQL. All values are bound parameters. */
export class Store {
  #statements = new Map();

  constructor(path) {
    this.path = path;
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL;');
    this.#migrate();
    this.settings = this.#settings();
    this.playbooks = this.#named('playbooks', ['name', 'description', 'params', 'steps', 'unchecked'], ['params', 'steps'], true, { unchecked: 0 });
    this.profiles = this.#named('profiles', ['name', 'fields'], ['fields']);
    this.credentials = {
      ...this.#named('credentials', ['name', 'kind', 'target', 'username_enc', 'secret_enc'], []),
      touch: (id) => this.run('UPDATE credentials SET last_used_at = ? WHERE id = ?', now(), id),
    };
    this.mailAccounts = this.#named('mail_accounts', ['name', 'from_name', 'from_address', 'imap_host', 'imap_port', 'imap_secure',
      'smtp_host', 'smtp_port', 'smtp_secure', 'credential_id'], [], false);
    this.jobs = this.#jobs();
    this.steps = this.#steps();
    this.approvals = this.#approvals();
    this.rules = this.#rules();
    this.schedules = this.#schedules();
    this.log = this.#log();
  }

  #prepare(sql) {
    let statement = this.#statements.get(sql);
    if (!statement) this.#statements.set(sql, statement = this.db.prepare(sql));
    return statement;
  }

  run(sql, ...values) { return this.#prepare(sql).run(...values); }
  get(sql, ...values) { return this.#prepare(sql).get(...values) ?? null; }
  all(sql, ...values) { return this.#prepare(sql).all(...values); }

  /** Everything inside succeeds or nothing does. Calls inside each other join the outer transaction. */
  transaction(work) {
    if (this.db.isTransaction) return work();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.isTransaction) this.db.exec('ROLLBACK');
      throw error;
    }
  }

  #migrate() {
    const version = this.db.prepare('PRAGMA user_version').get().user_version;
    if (version > MIGRATIONS.length) {
      this.db.close();
      throw new AppError(500, 'newer_database', 'The data was written by a newer version of Deskhand. Install that version again; nothing was changed.');
    }
    if (version > 0 && version < MIGRATIONS.length) {
      const copy = `${this.path}.v${version}`;
      if (existsSync(copy)) rmSync(copy);
      this.db.prepare('VACUUM INTO ?').run(copy);
    }
    for (let next = version; next < MIGRATIONS.length; next++) {
      this.transaction(() => {
        this.db.exec(MIGRATIONS[next]);
        this.db.exec(`PRAGMA user_version = ${next + 1}`);
      });
    }
  }

  /** Create, read, change and delete for tables with a unique name. */
  #named(table, columns, json, dated = true, defaults = {}) {
    const read = (row) => {
      if (!row) return null;
      for (const column of json) row[column] = JSON.parse(row[column]);
      return row;
    };
    const values = (row) => columns.map((column) => (json.includes(column) ? JSON.stringify(row[column]) : row[column] ?? defaults[column]));
    const get = (id) => read(this.get(`SELECT * FROM ${table} WHERE id = ?`, id));
    return {
      get,
      list: () => this.all(`SELECT * FROM ${table} ORDER BY name COLLATE NOCASE`).map(read),
      byName: (name) => read(this.get(`SELECT * FROM ${table} WHERE name = ?`, name)),
      create: (row) => {
        const time = now();
        const all = [...columns, 'created_at', ...(dated ? ['updated_at'] : [])];
        const { lastInsertRowid } = this.run(
          `INSERT INTO ${table} (${all.join(', ')}) VALUES (${all.map(() => '?').join(', ')})`,
          ...values(row), time, ...(dated ? [time] : []));
        return get(Number(lastInsertRowid));
      },
      update: (id, row) => {
        this.run(`UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(', ')}${dated ? ', updated_at = ?' : ''} WHERE id = ?`,
          ...values(row), ...(dated ? [now()] : []), id);
        return get(id);
      },
      remove: (id) => this.run(`DELETE FROM ${table} WHERE id = ?`, id).changes > 0,
    };
  }

  #settings() {
    return {
      get: (key, fallback = null) => {
        const row = this.get('SELECT value FROM settings WHERE key = ?', key);
        return row ? JSON.parse(row.value) : fallback;
      },
      set: (key, value) => this.run(
        'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value)),
      remove: (key) => this.run('DELETE FROM settings WHERE key = ?', key),
    };
  }

  #jobs() {
    const read = (row) => row && { ...row, params: JSON.parse(row.params) };
    const get = (id) => read(this.get('SELECT * FROM jobs WHERE id = ?', id));
    return {
      get,
      create: ({ kind, title, goal = null, playbook_id = null, schedule_id = null, params = {}, source, state = 'queued' }) => {
        const time = now();
        const { lastInsertRowid } = this.run(
          `INSERT INTO jobs (kind, title, goal, playbook_id, schedule_id, params, source, state, created_at, started_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          kind, title, goal, playbook_id, schedule_id, JSON.stringify(params), source, state, time, state === 'running' ? time : null);
        return get(Number(lastInsertRowid));
      },
      start: (id) => this.run("UPDATE jobs SET state = 'running', started_at = ? WHERE id = ? AND state = 'queued'", now(), id).changes > 0,
      setState: (id, state) => this.run(`UPDATE jobs SET state = ? WHERE id = ? AND state IN ${LIVE}`, state, id),
      end: (id, state, { summary = null, error = null } = {}) => this.run(
        `UPDATE jobs SET state = ?, summary = ?, error = ?, ended_at = ? WHERE id = ? AND state IN ${LIVE}`, state, summary, error, now(), id).changes > 0,
      addTokens: (id, input, output) => this.run('UPDATE jobs SET tokens_in = tokens_in + ?, tokens_out = tokens_out + ? WHERE id = ?', input, output, id),
      live: () => this.all(`SELECT * FROM jobs WHERE state IN ${LIVE} ORDER BY id`).map(read),
      liveForSchedule: (scheduleId) => this.get(`SELECT id FROM jobs WHERE schedule_id = ? AND state IN ${LIVE}`, scheduleId),
      search: ({ text = '', state = '', limit = 50, before = null }) => {
        const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
        return this.all(
          `SELECT * FROM jobs j WHERE (? = '' OR state = ?) AND (? IS NULL OR id < ?)
             AND (? = '' OR title LIKE ? ESCAPE '\\' OR goal LIKE ? ESCAPE '\\' OR summary LIKE ? ESCAPE '\\' OR error LIKE ? ESCAPE '\\'
               OR EXISTS (SELECT 1 FROM steps s WHERE s.job_id = j.id AND (s.title LIKE ? ESCAPE '\\' OR s.input LIKE ? ESCAPE '\\'
                 OR s.output LIKE ? ESCAPE '\\' OR s.error LIKE ? ESCAPE '\\')))
           ORDER BY id DESC LIMIT ?`,
          state, state, before, before, text, like, like, like, like, like, like, like, like, limit).map(read);
      },
      remove: (id) => this.run(`DELETE FROM jobs WHERE id = ? AND state NOT IN ${LIVE}`, id).changes > 0,
      olderThan: (time) => this.all(`SELECT id FROM jobs WHERE created_at < ? AND state NOT IN ${LIVE}`, time).map((row) => row.id),
      /** After a restart: nothing continues by itself. */
      interruptAll: () => this.transaction(() => {
        const time = now();
        const jobs = this.all(`SELECT id FROM jobs WHERE state IN ${LIVE}`).map((row) => row.id);
        this.run("UPDATE approvals SET state = 'cancelled', decided_at = ? WHERE state = 'pending'", time);
        this.run("UPDATE steps SET state = 'stopped', ended_at = ?, error = 'Deskhand was closed during this step.' WHERE state IN ('running','waiting')", time);
        this.run(`UPDATE jobs SET state = 'interrupted', ended_at = ?, error = 'Deskhand was closed before this job was finished.' WHERE state IN ${LIVE}`, time);
        return jobs;
      }),
    };
  }

  #steps() {
    const read = (row) => row && { ...row, input: JSON.parse(row.input) };
    const get = (id) => read(this.get('SELECT * FROM steps WHERE id = ?', id));
    return {
      get,
      forJob: (jobId) => this.all('SELECT * FROM steps WHERE job_id = ? ORDER BY seq', jobId).map(read),
      last: (jobId) => read(this.get('SELECT * FROM steps WHERE job_id = ? ORDER BY seq DESC LIMIT 1', jobId)),
      create: ({ job_id, title, tool, input }) => {
        const { lastInsertRowid } = this.run(
          `INSERT INTO steps (job_id, seq, title, tool, input, state, started_at)
           VALUES (?, (SELECT COALESCE(MAX(seq), 0) + 1 FROM steps WHERE job_id = ?), ?, ?, ?, 'running', ?)`,
          job_id, job_id, title, tool, JSON.stringify(input), now());
        return get(Number(lastInsertRowid));
      },
      setState: (id, state, decision) => this.run('UPDATE steps SET state = ?, decision = COALESCE(?, decision) WHERE id = ?', state, decision ?? null, id),
      end: (id, state, { output = null, error = null, hint = null, picture = null, decision = null } = {}) => {
        this.run(`UPDATE steps SET state = ?, output = ?, error = ?, hint = ?, picture = ?, decision = COALESCE(?, decision), ended_at = ? WHERE id = ?`,
          state, output, error, hint, picture, decision, now(), id);
        return get(id);
      },
    };
  }

  #approvals() {
    const read = (row) => row && { ...row, details: JSON.parse(row.details), warnings: JSON.parse(row.warnings) };
    const get = (id) => read(this.get('SELECT * FROM approvals WHERE id = ?', id));
    return {
      get,
      create: (row) => {
        const { lastInsertRowid } = this.run(
          `INSERT INTO approvals (job_id, step_id, kind, category, title, details, reason, warnings, rule_key, fingerprint, state, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
          row.job_id, row.step_id, row.kind, row.category, row.title, JSON.stringify(row.details), row.reason, JSON.stringify(row.warnings),
          row.rule_key ?? null, row.fingerprint, now(), row.expires_at);
        return get(Number(lastInsertRowid));
      },
      /** True only for the first decision. */
      decide: (id, state, answer = null) => this.run(
        "UPDATE approvals SET state = ?, answer = ?, decided_at = ? WHERE id = ? AND state = 'pending'", state, answer, now(), id).changes > 0,
      pending: () => this.all("SELECT * FROM approvals WHERE state = 'pending' ORDER BY id").map(read),
      forJob: (jobId) => this.all('SELECT * FROM approvals WHERE job_id = ? ORDER BY id', jobId).map(read),
    };
  }

  #rules() {
    return {
      list: () => this.all('SELECT * FROM rules ORDER BY label COLLATE NOCASE'),
      byKey: (key) => this.get('SELECT * FROM rules WHERE rule_key = ?', key),
      save: ({ rule_key, scope, label }) => {
        this.run(`INSERT INTO rules (rule_key, scope, label, created_at) VALUES (?, ?, ?, ?)
                  ON CONFLICT (rule_key) DO UPDATE SET scope = excluded.scope, label = excluded.label`, rule_key, scope, label, now());
        return this.get('SELECT * FROM rules WHERE rule_key = ?', rule_key);
      },
      used: (id) => this.run('UPDATE rules SET uses = uses + 1, last_used_at = ? WHERE id = ?', now(), id),
      remove: (id) => this.run('DELETE FROM rules WHERE id = ?', id).changes > 0,
    };
  }

  #schedules() {
    const read = (row) => row && { ...row, params: JSON.parse(row.params), active: row.active === 1 };
    const get = (id) => read(this.get('SELECT s.*, p.name AS playbook_name FROM schedules s JOIN playbooks p ON p.id = s.playbook_id WHERE s.id = ?', id));
    const values = (row) => [row.playbook_id, JSON.stringify(row.params), row.kind, row.at ?? null, row.time ?? null, row.minutes ?? null, row.active ? 1 : 0, row.next_run_at ?? null];
    return {
      get,
      list: () => this.all(`SELECT s.*, p.name AS playbook_name FROM schedules s JOIN playbooks p ON p.id = s.playbook_id
        ORDER BY s.active DESC, s.next_run_at IS NULL, s.next_run_at`).map(read),
      create: (row) => get(Number(this.run(
        'INSERT INTO schedules (playbook_id, params, kind, at, time, minutes, active, next_run_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ...values(row), now()).lastInsertRowid)),
      update: (id, row) => {
        this.run('UPDATE schedules SET playbook_id = ?, params = ?, kind = ?, at = ?, time = ?, minutes = ?, active = ?, next_run_at = ? WHERE id = ?', ...values(row), id);
        return get(id);
      },
      due: (time) => this.all('SELECT id FROM schedules WHERE active = 1 AND next_run_at <= ? ORDER BY next_run_at', time).map((row) => get(row.id)),
      /** Moves a due schedule on. Only the caller that still sees the old time gets true. */
      claim: (id, dueAt, next, active) => this.run(
        'UPDATE schedules SET next_run_at = ?, last_run_at = ?, active = ? WHERE id = ? AND next_run_at = ? AND active = 1',
        next, now(), active ? 1 : 0, id, dueAt).changes > 0,
      remove: (id) => this.run('DELETE FROM schedules WHERE id = ?', id).changes > 0,
    };
  }

  #log() {
    return {
      add: (type, text, { job_id = null, data = {} } = {}) => this.run(
        'INSERT INTO log (at, type, job_id, text, data) VALUES (?, ?, ?, ?, ?)', now(), type, job_id, text, JSON.stringify(data)),
      search: ({ text = '', type = '', limit = 100, before = null } = {}) => {
        const like = `%${text.replace(/[\\%_]/g, '\\$&')}%`;
        return this.all(`SELECT * FROM log WHERE (? = '' OR text LIKE ? ESCAPE '\\') AND (? = '' OR type = ?) AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?`,
          text, like, type, type, before, before, limit).map((row) => ({ ...row, data: JSON.parse(row.data) }));
      },
      removeBefore: (time) => this.run('DELETE FROM log WHERE at < ?', time),
    };
  }

  count(name, day) { return this.get('SELECT value FROM counters WHERE name = ? AND day = ?', name, day)?.value ?? 0; }

  /** Adds one if the limit is not reached yet. */
  countUp(name, day, limit) {
    return this.transaction(() => {
      if (this.count(name, day) >= limit) return false;
      this.run('INSERT INTO counters (name, day, value) VALUES (?, ?, 1) ON CONFLICT (name, day) DO UPDATE SET value = value + 1', name, day);
      return true;
    });
  }

  close() {
    this.#statements.clear();
    if (this.db.isOpen) this.db.close();
  }
}
