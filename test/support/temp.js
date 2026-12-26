import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const folders = [];
process.on('exit', () => {
  // At the very end, because databases and browsers must be closed before Windows lets go of the files.
  for (const folder of folders) {
    try { rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch { /* left for the system clean-up */ }
  }
});

/** A new empty folder, removed when the test file ends. */
export function tempFolder() {
  const folder = mkdtempSync(join(tmpdir(), 'deskhand-test-'));
  folders.push(folder);
  return folder;
}

/** A value that exists nowhere else, so that a search for it proves something. */
export const testSecret = () => `Pw"<${randomBytes(9).toString('hex')}&é`;
