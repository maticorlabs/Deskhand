import { createServer } from 'node:http';

/**
 * A simulated Claude API. `script` is a list of answers: { tool, input }, { text }, { status, message }, { stop }
 * or a function that gets the request and returns one of them.
 */
export async function simulatedAi(t, script = []) {
  const requests = [];
  const state = { script: [...script], usage: { input_tokens: 100, output_tokens: 20 }, delay: 0 };
  let number = 0;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const part of request) body += part;
    const send = (status, data) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(data)); };
    if (request.method === 'GET') return request.headers.authorization === 'Bearer sk-test-key-for-simulated-ai' ? send(200, { type: 'model', id: request.url.split('/').pop() }) : send(401, { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    const data = JSON.parse(body);
    requests.push({ url: request.url, headers: request.headers, body: data });
    if (state.delay) await new Promise((done) => setTimeout(done, state.delay));
    let next = state.script.length > 1 ? state.script.shift() : state.script[0];
    if (typeof next === 'function') next = next(data);
    if (next.status) return send(next.status, { type: 'error', error: { type: 'error', message: next.message ?? 'simulated' } });
    const content = [...(next.text ? [{ type: 'text', text: next.text }] : []), ...(next.tool ? [{ type: 'tool_use', id: `toolu_${++number}`, name: next.tool, input: next.input ?? {} }] : [])];
    return send(200, { id: `msg_${number}`, type: 'message', role: 'assistant', model: data.model, content, stop_reason: next.stop ?? (next.tool ? 'tool_use' : 'end_turn'), stop_sequence: null, usage: next.usage ?? state.usage });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  /** What Claude was told about the last step. */
  const lastResult = (index = -1) => requests.at(index).body.messages.at(-1).content[0];
  return { requests, state, lastResult, url: `http://127.0.0.1:${server.address().port}`, key: 'sk-test-key-for-simulated-ai' };
}
