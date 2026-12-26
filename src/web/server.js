import { createHash, randomUUID } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { AppError, StepError } from '../errors.js';
import { check } from '../core/schema.js';

const BODY_LIMIT = 1_000_000;
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml' };
const HEADERS = {
  'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin', 'cross-origin-opener-policy': 'same-origin', 'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
};

/** All files of the interface, read once. Only these can be requested. */
function loadFiles(folder) {
  const files = new Map();
  for (const entry of readdirSync(folder, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !TYPES[extname(entry.name)]) continue;
    const path = join(entry.parentPath, entry.name);
    const content = readFileSync(path);
    files.set(path.slice(folder.length).replaceAll('\\', '/'), { content, type: TYPES[extname(entry.name)], tag: `"${createHash('sha256').update(content).digest('base64url').slice(0, 20)}"` });
  }
  files.set('/', files.get('/index.html'));
  return files;
}

async function readBody(request) {
  if (!/^application\/json\b/i.test(request.headers['content-type'] ?? '')) throw new AppError(415, 'content_type', 'The request must be JSON.');
  if (Number(request.headers['content-length'] ?? 0) > BODY_LIMIT) throw new AppError(413, 'too_large', 'The request is larger than 1 MB.');
  const parts = []; let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > BODY_LIMIT) throw new AppError(413, 'too_large', 'The request is larger than 1 MB.');
    parts.push(part);
  }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); } catch { throw new AppError(400, 'json', 'The request is not valid JSON.'); }
}

/** Finds the route for a path like /api/jobs/12/stop. */
function match(routes, method, path) {
  let other = false;
  for (const route of routes) {
    const found = route.pattern.exec(path);
    if (!found) continue;
    if (route.method === method) return { route, params: found.slice(1).map((part) => (/^\d{1,15}$/.test(part) ? Number(part) : part)) };
    other = true;
  }
  throw other ? new AppError(405, 'method', 'This is not possible here.') : new AppError(404, 'not_found', 'This address does not exist.');
}

/** Local HTTP server. It answers only requests that name this PC and, except for health and the page itself, carry a token. */
export function createWebServer({ port, folder, routes, access, redactor, logger, events }) {
  const files = loadFiles(folder);
  const table = routes.map(([method, path, options, handler]) => ({ method, pattern: new RegExp(`^/api${path.replace(/:id/g, '(\\d{1,15})').replace(/:name/g, '([\\w.-]{1,100})')}$`), ...options, handler }));
  const streams = new Set();

  const send = (response, status, body, headers = {}) => {
    response.writeHead(status, { ...HEADERS, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });
    response.end(body === undefined ? '' : JSON.stringify(redactor.cleanAll(body)));
  };

  function guard(request) {
    const own = server.address()?.port;
    const hosts = [`127.0.0.1:${own}`, `localhost:${own}`];
    if (!hosts.includes(request.headers.host)) throw new AppError(403, 'host', 'This address is not allowed.');
    const { origin, 'sec-fetch-site': site } = request.headers;
    if (origin !== undefined && origin !== `http://${request.headers.host}`) throw new AppError(403, 'origin', 'Other sites may not use Deskhand.');
    if (site !== undefined && !['same-origin', 'none'].includes(site) && request.url.startsWith('/api/')) throw new AppError(403, 'origin', 'Other sites may not use Deskhand.');
  }

  function stream(request, response) {
    if (streams.size >= 20) throw new AppError(429, 'too_many', 'Too many pages are open.');
    response.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-store' });
    response.write(': hello\n\n');
    const end = events.listen((event) => response.write(`data: ${JSON.stringify(event)}\n\n`));
    const beat = setInterval(() => response.write(': still here\n\n'), 20_000);
    streams.add(response);
    response.on('close', () => { end(); clearInterval(beat); streams.delete(response); });
  }

  async function answer(request, response) {
    guard(request);
    if (!request.url.startsWith('/') || !URL.canParse(`http://this-pc${request.url}`)) throw new AppError(400, 'address', 'The address is not valid.');
    const url = new URL(`http://this-pc${request.url}`);
    const path = url.pathname;
    if (!path.startsWith('/api/')) {
      const file = files.get(path);
      if (!file) throw new AppError(404, 'not_found', 'This page does not exist.');
      if (!['GET', 'HEAD'].includes(request.method)) throw new AppError(405, 'method', 'This is not possible here.');
      const headers = { ...HEADERS, 'content-type': file.type, 'cache-control': 'no-cache', etag: file.tag };
      if (request.headers['if-none-match'] === file.tag) { response.writeHead(304, headers); return void response.end(); }
      response.writeHead(200, headers);
      return void response.end(request.method === 'HEAD' ? undefined : file.content);
    }
    // The token is checked before anything about the address is revealed.
    const role = access.roleOf(request.headers.authorization);
    const open = table.find((route) => route.open && route.method === request.method && route.pattern.test(path));
    if (!role && !open) throw new AppError(401, 'locked', 'This page is locked. Open Deskhand with start.cmd to unlock it.');
    const { route, params } = match(table, request.method, path);
    if (!route.open && !(route.roles ?? ['page']).includes(role)) throw new AppError(403, 'role', 'This is allowed only on the page of Deskhand.');
    if (route.stream) return stream(request, response);
    const query = route.query ? check({ type: 'object', properties: route.query }, Object.fromEntries([...url.searchParams].map(([key, value]) => [key, route.query[key]?.type === 'integer' && /^\d+$/.test(value) ? Number(value) : value]))) : {};
    const body = route.body ? check(route.body, await readBody(request)) : undefined;
    const result = await route.handler({ params, query, body, role, request });
    if (result?.file) {
      response.writeHead(200, { ...HEADERS, 'content-type': result.type, 'cache-control': 'private, max-age=3600' });
      return void response.end(result.file);
    }
    return send(response, result === undefined ? 204 : route.status ?? 200, result);
  }

  const server = createServer((request, response) => {
    answer(request, response).catch((error) => {
      if (response.headersSent) return void response.destroy();
      if (error instanceof AppError) return send(response, error.status, { error: { code: error.code, message: error.message, ...(error.field ? { field: error.field } : {}) } }, error.status === 413 ? { connection: 'close' } : {});
      if (error instanceof StepError) return send(response, 422, { error: { code: 'failed', message: [error.message, error.hint].filter(Boolean).join(' ') } });
      if (error.code === 'ECONNRESET' || request.destroyed) return void response.destroy();
      const id = randomUUID().slice(0, 8);
      logger.error(`${request.method} ${request.url.split('?')[0]}, error ${id}`, error);
      return send(response, 500, { error: { code: 'unexpected', message: `An unexpected error happened (${id}). Details are in deskhand.log.` } });
    });
  });
  server.headersTimeout = 10_000;
  server.requestTimeout = 60_000;

  return {
    server,
    listen: (wanted = port) => new Promise((done, failed) => {
      server.once('error', failed);
      server.listen(wanted, '127.0.0.1', () => { server.off('error', failed); done(server.address().port); });
    }),
    close: () => new Promise((done) => {
      if (!server.listening) return void done();
      server.close(() => done());
      server.closeAllConnections();
    }),
  };
}
