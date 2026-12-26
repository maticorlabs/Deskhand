const KEY = 'deskhand-token';
let token = localStorage.getItem(KEY);
const listeners = new Set();
let stream = null;

export class ApiError extends Error {
  constructor(status, { code = 'unknown', message, field } = {}) {
    super(message ?? 'Deskhand did not answer as expected.');
    Object.assign(this, { status, code, field });
  }
}

export const isUnlocked = () => Boolean(token);
export function lock() { token = null; localStorage.removeItem(KEY); stream?.abort(); }

/** Exchanges the one-time code of the address for a token and removes it from the address. */
export async function unlock(code) {
  history.replaceState(null, '', '/');
  const { token: fresh } = await send('POST', '/session', { code }, true);
  token = fresh;
  localStorage.setItem(KEY, fresh);
}

async function request(method, path, body, open, signal) {
  try {
    return await fetch(`/api${path}`, { method, signal, cache: 'no-store', headers: { ...(open ? {} : { authorization: `Bearer ${token}` }), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw new ApiError(0, { code: 'offline', message: 'Deskhand is not running or not reachable.' }); }
}

async function send(method, path, body, open = false) {
  const response = await request(method, path, body, open);
  if (response.status === 204) return null;
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  if (response.status === 401 && !open) { lock(); dispatchEvent(new Event('locked')); }
  throw new ApiError(response.status, data.error);
}

export const get = (path) => send('GET', path);
export const post = (path, body) => send('POST', path, body);
export const put = (path, body) => send('PUT', path, body);
export const remove = (path) => send('DELETE', path);
export async function picture(name) {
  const response = await request('GET', `/pictures/${encodeURIComponent(name)}`);
  if (!response.ok) throw new ApiError(response.status, { message: 'The picture is no longer there.' });
  return URL.createObjectURL(await response.blob());
}

export function listen(listener) { listeners.add(listener); return () => listeners.delete(listener); }
const tell = (event) => { for (const listener of [...listeners]) listener(event); };

/** Keeps the event stream open. EventSource cannot send the token, so the stream is read by hand. */
export async function follow() {
  let connected = false;
  while (token) {
    try {
      stream = new AbortController();
      const response = await request('GET', '/events', undefined, false, stream.signal);
      if (response.status === 401) { lock(); dispatchEvent(new Event('locked')); return; }
      if (!response.ok) throw new Error('no stream');
      connected = true;
      tell({ type: 'online' });
      const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
      let text = '';
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += value;
        const parts = text.split('\n\n');
        text = parts.pop();
        for (const part of parts) if (part.startsWith('data: ')) tell(JSON.parse(part.slice(6)));
      }
    } catch { /* the loop tries again */ }
    if (!token) return;
    if (connected || connected === false) tell({ type: 'offline' });
    connected = null;
    await new Promise((done) => setTimeout(done, 2000));
  }
}
