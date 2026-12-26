import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { AppError } from '../errors.js';

const readRuntime = (path) => { try { return JSON.parse(readFileSync(path, 'utf8')); } catch { return null; } };
export const isAlive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };

/** Calls the running Deskhand with the token from its data folder. */
export async function call(runtime, method, path, { body, signal, timeout = 10_000 } = {}) {
  const response = await fetch(`http://127.0.0.1:${runtime.port}/api${path}`, {
    method, signal: signal ?? AbortSignal.timeout(timeout),
    headers: { authorization: `Bearer ${runtime.token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new AppError(response.status, data?.error?.code ?? 'failed', data?.error?.message ?? 'Deskhand did not answer as expected.', data?.error?.field);
  return data;
}

/** The running Deskhand of this data folder, or null. Waits for one that is just starting, and fails if a running one does not answer. */
export async function running(path, { timeout = 3000 } = {}) {
  let slow = 0;
  for (let i = 0; i < 60; i++) {
    const runtime = readRuntime(path);
    if (!runtime || !isAlive(runtime.pid)) return null;
    if (runtime.port) {
      // The process number may belong to another program by now. Only our own service knows the token.
      try { await call(runtime, 'POST', '/session/code', { timeout }); return runtime; } catch (error) {
        if (error.name !== 'TimeoutError') return null;
        if (++slow === 3) throw new AppError(503, 'no_answer', `Deskhand is running (process ${runtime.pid}) but does not answer. Wait a moment, or end this process in the Task Manager.`);
        continue;
      }
    }
    await pause(250);
  }
  return null;
}

/**
 * Reserves the data folder for this process. False when another living process has it.
 * A named pipe exists only once and disappears with its process, however that ends.
 */
export async function reserve(path) {
  const name = createHash('sha256').update(resolve(dirname(path)).toLowerCase()).digest('hex').slice(0, 40);
  const lock = createServer((socket) => socket.destroy());
  const free = await new Promise((done, failed) => {
    lock.once('error', (error) => (['EADDRINUSE', 'EACCES'].includes(error.code) ? done(false) : failed(error)));
    lock.listen(`\\\\.\\pipe\\deskhand-${name}`, () => done(true));
  });
  if (!free) return false;
  lock.unref();
  writeFileSync(path, JSON.stringify({ pid: process.pid, port: null }));
  return true;
}

export const publish = (path, port, token) => writeFileSync(path, JSON.stringify({ pid: process.pid, port, token }));

export function release(path) { if (readRuntime(path)?.pid === process.pid) rmSync(path, { force: true }); }

/** Opens an address in the browser that the person normally uses. */
export function openPage(address) {
  const program = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'rundll32.exe');
  spawn(program, ['url.dll,FileProtocolHandler', address], { detached: true, stdio: 'ignore' }).on('error', () => {}).unref();
}
