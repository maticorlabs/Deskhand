import { appendFileSync, renameSync, statSync } from 'node:fs';

const LIMIT = 2_000_000;

/** Technical log in the data folder: two files of at most 2 MB, without secrets. */
export class Logger {
  constructor(path, redactor) {
    this.path = path;
    this.redactor = redactor;
  }

  write(level, message, error) {
    const detail = error ? ` | ${error.stack ?? error}` : '';
    const line = this.redactor.clean(`${new Date().toISOString()} ${level} ${message}${detail}`).replace(/\r?\n/g, '\\n');
    try {
      if ((statSync(this.path, { throwIfNoEntry: false })?.size ?? 0) > LIMIT) renameSync(this.path, `${this.path}.old`);
      appendFileSync(this.path, line + '\n');
    } catch { /* a full disk must not end the program */ }
  }

  info(message) { this.write('info', message); }
  error(message, error) { this.write('error', message, error); }
}
