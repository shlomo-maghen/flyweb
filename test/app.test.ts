import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { openDb } from '../src/db.ts';
import { LlmError } from '../src/llm.ts';
import type { Chat } from '../src/llm.ts';
import { createApp } from '../src/server.ts';
import { fakeChat, RESTAURANT_PROMPT, REVISED_PROMPT } from './helpers.ts';

async function start(chat: Chat) {
  const db = openDb(':memory:');
  const server = createApp({ db, chat });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  const post = (path: string, body?: unknown) => fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { origin, post, db, close: () => { server.close(); server.closeAllConnections(); db.close(); } };
}

test('prompt -> proposal -> approval -> served pages', async (t) => {
  const { chat, calls } = fakeChat();
  const app = await start(chat);
  t.after(app.close);

  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  const base = app.origin + '/s/' + id;

  const unbuilt = await (await fetch(base + '/')).text();
  assert.match(unbuilt, /Not built yet/);

  // The model's rewrite is only a proposal: the owner's text stays and nothing is built.
  const proposed = await (await app.post('/api/sites/' + id + '/clarify', { prompt: RESTAURANT_PROMPT })).json() as any;
  assert.equal(proposed.prompt, RESTAURANT_PROMPT);
  assert.equal(proposed.proposal.prompt, REVISED_PROMPT);
  assert.equal(proposed.site, null);
  assert.deepEqual(proposed.versions.map((v: any) => v.author), ['user']);
  assert.deepEqual(calls.map((c) => c.schemaName), ['clarified_prompt']);

  // Building the proposed text approves it, and both versions are kept.
  const res = await app.post('/api/sites/' + id + '/build', { prompt: REVISED_PROMPT });
  assert.equal(res.status, 200);
  const state = await res.json() as any;
  assert.equal(state.proposal, null);
  assert.equal(state.prompt, REVISED_PROMPT);
  assert.equal(state.builtPrompt, REVISED_PROMPT);
  assert.equal(state.changes.length, 1);
  assert.equal(state.questions[0].question, 'Should the reservation form also ask for a time?');
  assert.deepEqual(state.versions.map((v: any) => [v.author, v.prompt]), [['llm', REVISED_PROMPT], ['user', RESTAURANT_PROMPT]]);
  assert.deepEqual(state.site.pages.map((p: any) => p.route), ['/', '/reservations']);
  // The spec is compiled from the approved text.
  assert.deepEqual(calls.map((c) => c.schemaName), ['clarified_prompt', 'site_spec']);
  assert.ok(calls[1].user.includes(REVISED_PROMPT));

  const home = await (await fetch(base + '/')).text();
  const order = ['href="/s/' + id + '/reservations"', 'data-slideshow', '>Hours', '>Phone'].map((needle) => home.indexOf(needle));
  assert.ok(order.every((i) => i >= 0), 'home has link, slideshow, hours, phone: ' + order);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'in the order the prompt gives');

  const form = await (await fetch(base + '/reservations')).text();
  assert.match(form, /<input type="date" id="s0-date" name="date" required>/);
  assert.match(form, /<input type="tel"/);
  assert.match(form, /<input type="number"[^>]*name="party_size"/);
  assert.match(form, new RegExp('action="/s/' + id + '/_submit"'));

  const submitted = await fetch(base + '/_submit', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: '_form=Reservations&name=%3Cb%3EAda%3C%2Fb%3E&party_size=4' });
  const thanks = await submitted.text();
  assert.match(thanks, /Thank you/);
  assert.ok(thanks.includes('&lt;b&gt;Ada&lt;/b&gt;') && !thanks.includes('<b>Ada'), 'submitted values are escaped');

  assert.equal((await fetch(base + '/nope')).status, 404);
  assert.equal((await fetch(app.origin + '/s/unknown/')).status, 404);
  assert.equal((await fetch(base, { redirect: 'manual' })).headers.get('location'), '/s/' + id + '/');

  // Serving pages never calls the model.
  assert.equal(calls.length, 2);
});

test('answers are sent to the model with the prompt', async (t) => {
  const { chat, calls } = fakeChat();
  const app = await start(chat);
  t.after(app.close);
  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  await app.post('/api/sites/' + id + '/clarify', { prompt: REVISED_PROMPT, answers: [{ question: 'Ask for a time?', answer: 'Yes' }, { question: 'Skipped?', answer: ' ' }] });
  assert.match(calls[0].user, /Q: Ask for a time\?\nA: Yes/);
  assert.doesNotMatch(calls[0].user, /Skipped/);
});

test('a failed build keeps the owner\'s text and the previous site', async (t) => {
  let fail = false;
  const { chat } = fakeChat();
  const app = await start(async (req) => { if (fail) throw new LlmError('Cannot reach the LLM'); return chat(req); });
  t.after(app.close);
  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  await app.post('/api/sites/' + id + '/build', { prompt: RESTAURANT_PROMPT });

  fail = true;
  const res = await app.post('/api/sites/' + id + '/build', { prompt: 'a new idea' });
  assert.equal(res.status, 502);
  assert.match((await res.json() as any).error, /Cannot reach the LLM/);
  const state = await (await fetch(app.origin + '/api/sites/' + id)).json() as any;
  assert.equal(state.prompt, 'a new idea');
  assert.equal(state.builtPrompt, RESTAURANT_PROMPT);
  assert.equal((await fetch(app.origin + '/s/' + id + '/reservations')).status, 200);
});

test('an empty rewrite from the model does not wipe the prompt', async (t) => {
  const { chat } = fakeChat({ clarified_prompt: { prompt: '  ', changes: ['deleted everything'], questions: [] } });
  const app = await start(chat);
  t.after(app.close);
  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  const state = await (await app.post('/api/sites/' + id + '/clarify', { prompt: RESTAURANT_PROMPT })).json() as any;
  assert.equal(state.prompt, RESTAURANT_PROMPT);
  assert.equal(state.proposal.prompt, RESTAURANT_PROMPT);
  assert.deepEqual(state.proposal.changes, []);
});

test('declining a proposal builds the owner\'s own text', async (t) => {
  const { chat, calls } = fakeChat();
  const app = await start(chat);
  t.after(app.close);
  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  await app.post('/api/sites/' + id + '/clarify', { prompt: RESTAURANT_PROMPT });
  const state = await (await app.post('/api/sites/' + id + '/build', { prompt: RESTAURANT_PROMPT })).json() as any;
  assert.equal(state.prompt, RESTAURANT_PROMPT);
  assert.equal(state.builtPrompt, RESTAURANT_PROMPT);
  assert.ok(calls[1].user.includes(RESTAURANT_PROMPT));
  assert.deepEqual(state.versions.map((v: any) => v.author), ['user']);
});

test('answers refine the pending proposal, and editing the prompt discards it', async (t) => {
  const { chat, calls } = fakeChat();
  const app = await start(chat);
  t.after(app.close);
  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  await app.post('/api/sites/' + id + '/clarify', { prompt: RESTAURANT_PROMPT });
  const state = await (await app.post('/api/sites/' + id + '/clarify', { prompt: RESTAURANT_PROMPT, answers: [{ question: 'Time?', answer: 'Yes' }] })).json() as any;
  assert.ok(calls[1].user.includes(REVISED_PROMPT));
  assert.equal(state.prompt, RESTAURANT_PROMPT);

  await app.post('/api/sites/' + id + '/prompt', { prompt: 'something else' });
  assert.equal((await (await fetch(app.origin + '/api/sites/' + id)).json() as any).proposal, null);
});

test('a generated design is built on request and can be compared with the standard one', async (t) => {
  const { chat, calls } = fakeChat({
    page_html: { html: "<section class='hero'><h1>Welcome in</h1></section>" },
    site_css: { palette: {}, rules: [{ selector: '.g-hero', css: 'padding: 5rem' }] },
  });
  const app = await start(chat);
  t.after(app.close);
  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  const state = await (await app.post('/api/sites/' + id + '/build', { prompt: RESTAURANT_PROMPT, generateDesign: true })).json() as any;
  assert.deepEqual(calls.map((c) => c.schemaName), ['site_spec', 'page_html', 'page_html', 'site_css']);
  assert.equal(state.prompt, RESTAURANT_PROMPT);
  const res = await fetch(app.origin + '/s/' + id + '/');
  assert.match(res.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  const generated = await res.text();
  assert.ok(generated.includes('padding: 5rem') && generated.includes('data-slideshow'));
  assert.doesNotMatch(await (await fetch(app.origin + '/s/' + id + '/?_design=standard')).text(), /g-hero/);

  // A later build without the option goes back to the standard design.
  await app.post('/api/sites/' + id + '/build', { prompt: RESTAURANT_PROMPT });
  assert.doesNotMatch(await (await fetch(app.origin + '/s/' + id + '/')).text(), /g-hero/);
});

test('text edited while a build runs is not overwritten', async (t) => {
  const { chat } = fakeChat();
  let edit = async () => {};
  const app = await start(async (req) => { await edit(); return chat(req); });
  t.after(app.close);
  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  edit = async () => { await app.post('/api/sites/' + id + '/prompt', { prompt: 'newer text' }); };
  const state = await (await app.post('/api/sites/' + id + '/build', { prompt: RESTAURANT_PROMPT })).json() as any;
  assert.equal(state.prompt, 'newer text');
  assert.equal(state.builtPrompt, RESTAURANT_PROMPT);
});

test('editor pages, autosave and input validation', async (t) => {
  const app = await start(fakeChat().chat);
  t.after(app.close);
  const { id } = await (await app.post('/api/sites')).json() as { id: string };
  assert.match(await (await fetch(app.origin + '/')).text(), /flyweb sites/);
  assert.match(await (await fetch(app.origin + '/edit/' + id)).text(), /id="prompt"/);
  assert.equal((await fetch(app.origin + '/assets/editor.js')).headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal((await fetch(app.origin + '/assets/..%2Fsrc%2Fmain.ts')).status, 404);

  assert.equal((await app.post('/api/sites/' + id + '/prompt', { prompt: 'draft' })).status, 200);
  const list = await (await fetch(app.origin + '/api/sites')).json() as any[];
  assert.deepEqual(list.map((s) => [s.id, s.prompt, s.built]), [[id, 'draft', false]]);

  assert.equal((await app.post('/api/sites/' + id + '/build', { prompt: '   ' })).status, 400);
  assert.equal((await app.post('/api/sites/' + id + '/build', {})).status, 400);
  assert.equal((await app.post('/api/sites/nope/build', { prompt: 'x' })).status, 404);
});
