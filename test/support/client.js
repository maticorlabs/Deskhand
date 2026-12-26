import { request } from 'node:http';
import { testApp } from './app.js';

/** The program with its web server, and a page that is already unlocked. */
export async function testServer(t, env) {
  const app = await testApp(t, env);
  const port = await app.start();
  const token = app.access.exchange(app.access.createCode());
  /** Sends any headers, also ones that fetch would not allow. */
  const raw = (method, path, { headers = {}, body } = {}) => new Promise((done, failed) => {
    const sent = request({ host: '127.0.0.1', port, method, path, headers }, (response) => {
      const parts = [];
      response.on('data', (part) => parts.push(part));
      response.on('end', () => {
        const text = Buffer.concat(parts).toString('utf8');
        let data; try { data = JSON.parse(text); } catch { data = null; }
        done({ status: response.statusCode, headers: response.headers, text, data });
      });
    });
    sent.on('error', failed);
    sent.end(body);
  });
  const api = (method, path, body, headers = {}) => raw(method, `/api${path}`, {
    headers: { authorization: `Bearer ${token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
  });
  return { app, port, token, raw, api };
}
