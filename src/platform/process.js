import { spawn, execFile } from 'node:child_process';
import { join } from 'node:path';
import { StepError } from '../errors.js';

const LIMIT = 200_000;
const taskkill = () => join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'taskkill.exe');

/** Ends a process and everything it started. */
export const endTree = (pid) => new Promise((done) => {
  execFile(taskkill(), ['/PID', String(pid), '/T', '/F'], { windowsHide: true, timeout: 5000 }, () => done());
});

function decode(buffer) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { return new TextDecoder('windows-1252').decode(buffer); }
}

/** Environment for child processes, without keys and Deskhand's own settings. */
export function childEnvironment(env = process.env) {
  return Object.fromEntries(Object.entries(env).filter(([name]) => !/^(deskhand_|anthropic_|claude|node_options$)/i.test(name)));
}

/**
 * Runs a program without a command interpreter and collects its output.
 * At the time limit or when the signal fires, it is ended with all its children.
 */
export function runProcess({ file, args = [], cwd, input = '', timeout = 60000, signal, env = childEnvironment() }) {
  return new Promise((done, failed) => {
    if (signal?.aborted) return failed(signal.reason);
    const child = spawn(file, args, { cwd, env, windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'pipe'] });
    const parts = { stdout: [], stderr: [] };
    const sizes = { stdout: 0, stderr: 0 };
    let cut = false; let timedOut = false; let finished = false;
    for (const name of ['stdout', 'stderr']) {
      child[name].on('data', (chunk) => {
        const room = LIMIT - sizes[name];
        if (chunk.length > room) cut = true;
        if (room > 0) parts[name].push(chunk.subarray(0, room));
        sizes[name] += Math.min(chunk.length, Math.max(room, 0));
      });
    }
    const end = () => { if (child.pid) endTree(child.pid).then(() => child.kill()); };
    const timer = setTimeout(() => { timedOut = true; end(); }, timeout);
    signal?.addEventListener('abort', end, { once: true });
    const settle = (code) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', end);
      child.stdout.destroy(); child.stderr.destroy();
      if (signal?.aborted) return failed(signal.reason);
      return done({ code, timedOut, cut, stdout: decode(Buffer.concat(parts.stdout)), stderr: decode(Buffer.concat(parts.stderr)) });
    };
    child.on('error', (error) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', end);
      failed(new StepError(error.code === 'EACCES' || /elevation/i.test(error.message)
        ? 'Windows only starts this program with administrator rights, which Deskhand does not have.'
        : `The program could not be started: ${error.message}`));
    });
    child.on('close', settle);
    // A program that was left running in the background may keep the output open; do not wait for it.
    child.on('exit', (code) => setTimeout(() => settle(code), 700));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    return undefined;
  });
}
