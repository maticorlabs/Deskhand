import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { StepError } from '../errors.js';

const SCRIPT = join(import.meta.dirname, 'helper.ps1');
export const powershellPath = () => join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');

/**
 * One long-lived Windows PowerShell that knows UI Automation, DPAPI and the PowerShell parser.
 * Requests run one after another; each line is Base64 so that no text encoding can get in the way.
 */
export class Helper {
  #child = null;
  #next = 1;
  #tail = Promise.resolve();
  #closed = false;

  constructor({ logger } = {}) { this.logger = logger; }

  #start() {
    const child = spawn(powershellPath(), ['-NoProfile', '-NonInteractive', '-NoLogo', '-Sta', '-ExecutionPolicy', 'Bypass', '-File', SCRIPT],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    child.waiting = new Map();
    let trouble = '';
    child.stderr.setEncoding('utf8').on('data', (text) => { trouble = (trouble + text).slice(-2000); });
    createInterface({ input: child.stdout }).on('line', (line) => {
      let answer;
      try { answer = JSON.parse(Buffer.from(line.trim(), 'base64').toString('utf8')); } catch { return; }
      const waiting = child.waiting.get(answer.id);
      if (!waiting) return;
      child.waiting.delete(answer.id);
      waiting(answer);
    });
    const ended = () => {
      if (this.#child === child) this.#child = null;
      if (trouble) this.logger?.error(`Windows helper: ${trouble}`);
      // Only requests of this process: a successor may already be at work.
      for (const [id, waiting] of child.waiting) waiting({ id, ok: false, code: 'helper', error: 'The Windows helper ended unexpectedly.' });
      child.waiting.clear();
    };
    child.on('error', ended);
    child.on('exit', ended);
    child.stdin.on('error', () => {});
    this.#child = child;
  }

  get pid() { return this.#child?.pid ?? null; }

  /** Runs one operation of helper.ps1. Rejects with a StepError whose text is meant for the person. */
  call(op, args = {}, { timeout = 30000, signal } = {}) {
    const work = this.#tail.then(() => this.#send(op, args, timeout, signal));
    this.#tail = work.catch(() => {});
    return work;
  }

  async #send(op, args, timeout, signal) {
    if (this.#closed) throw new StepError('Deskhand is closing.');
    signal?.throwIfAborted();
    if (!this.#child) this.#start();
    const child = this.#child;
    const id = this.#next++;
    let timer; let onAbort;
    const answer = await new Promise((done) => {
      child.waiting.set(id, done);
      const giveUp = (code, error) => {
        child.waiting.delete(id);
        child.kill();
        if (this.#child === child) this.#child = null;
        done({ ok: false, code, error });
      };
      timer = setTimeout(() => giveUp('timeout', 'Windows did not answer in time.'), timeout);
      onAbort = () => giveUp('stopped', 'Stopped.');
      signal?.addEventListener('abort', onAbort, { once: true });
      child.stdin.write(Buffer.from(JSON.stringify({ id, op, args }), 'utf8').toString('base64') + '\n');
    });
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
    signal?.throwIfAborted();
    if (!answer.ok) {
      const error = new StepError(answer.error, answer.hint || undefined);
      error.code = answer.code;
      throw error;
    }
    return answer.result ?? {};
  }

  close() {
    this.#closed = true;
    this.#child?.stdin.end();
    this.#child?.kill();
    this.#child = null;
  }
}
