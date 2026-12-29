import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { LlmError, makeChat, parseJson } from '../src/llm.ts';

const FENCE = String.fromCharCode(96).repeat(3);
const request = { system: 'sys', user: 'hello', schemaName: 'thing', schema: { type: 'object' } };

/** A fake OpenAI-compatible endpoint. handler returns [status, message content]. */
async function endpoint(t: { after(fn: () => void): void }, handler: (body: any, n: number) => [number, string]) {
  const seen: any[] = [];
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    const body = JSON.parse(text);
    seen.push({ url: req.url, auth: req.headers.authorization, body });
    const [status, content] = handler(body, seen.length);
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(status === 200 ? { choices: [{ message: { role: 'assistant', content } }] } : { error: { message: content } }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
  return { seen, chat: makeChat({ baseUrl, apiKey: 'k', model: 'm', timeoutMs: 5000 }) };
}

test('parseJson tolerates fences and prose', () => {
  assert.deepEqual(parseJson(FENCE + 'json\n{"a":1}\n' + FENCE), { a: 1 });
  assert.deepEqual(parseJson('Sure! {"a":{"b":2}} hope that helps'), { a: { b: 2 } });
  assert.throws(() => parseJson('no json here'));
});

test('sends a json_schema request and parses the reply', async (t) => {
  const { seen, chat } = await endpoint(t, () => [200, '{"ok":true}']);
  assert.deepEqual(await chat(request), { ok: true });
  assert.equal(seen[0].url, '/v1/chat/completions');
  assert.equal(seen[0].auth, 'Bearer k');
  assert.equal(seen[0].body.model, 'm');
  assert.equal(seen[0].body.response_format.type, 'json_schema');
  assert.deepEqual(seen[0].body.messages.map((m: any) => m.role), ['system', 'user']);
});

test('falls back to json_object mode when the provider rejects json_schema, and stays there', async (t) => {
  const { seen, chat } = await endpoint(t, (body) => (body.response_format.type === 'json_schema' ? [400, 'unsupported'] : [200, '{"ok":1}']));
  assert.deepEqual(await chat(request), { ok: 1 });
  assert.deepEqual(await chat(request), { ok: 1 });
  assert.deepEqual(seen.map((s) => s.body.response_format.type), ['json_schema', 'json_object', 'json_object']);
  assert.match(seen[1].body.messages[0].content, /JSON Schema/);
});

test('retries once on unparseable output, then gives up', async (t) => {
  const flaky = await endpoint(t, (_b, n) => [200, n === 1 ? 'oops' : '{"ok":2}']);
  assert.deepEqual(await flaky.chat(request), { ok: 2 });
  const broken = await endpoint(t, () => [200, 'oops']);
  await assert.rejects(broken.chat(request), LlmError);
  assert.equal(broken.seen.length, 2);
});

test('reports provider errors and unreachable servers as LlmError', async (t) => {
  const missing = await endpoint(t, () => [404, 'model not found']);
  await assert.rejects(missing.chat(request), /HTTP 404.*ollama pull m/s);
  const dead = makeChat({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: '', model: 'm', timeoutMs: 5000 });
  await assert.rejects(dead(request), /Cannot reach the LLM/);
});

test('sends reasoning_effort only when configured, and does not retry a reply that was cut off', async (t) => {
  const bodies: any[] = [];
  const message: Record<string, unknown> = { content: '', reasoning: 'Let me think' };
  const server = http.createServer(async (req, res) => {
    let text = '';
    for await (const c of req) text += c;
    bodies.push(JSON.parse(text));
    res.end(JSON.stringify({ choices: [{ message, finish_reason: 'length' }] }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.close(); server.closeAllConnections(); });
  const cfg = { baseUrl: 'http://127.0.0.1:' + (server.address() as AddressInfo).port, apiKey: '', model: 'm', timeoutMs: 5000 };

  await assert.rejects(makeChat(cfg)(request), /still thinking.*LLM_REASONING=none/);
  assert.equal(bodies.length, 1);
  assert.ok(!('reasoning_effort' in bodies[0]));

  message.content = '{"html":"<p>';
  await assert.rejects(makeChat({ ...cfg, reasoning: 'none' })(request), /cut off at the token limit/);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].reasoning_effort, 'none');
});
