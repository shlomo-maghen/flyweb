'use strict';
const id = location.pathname.split('/').pop();
const api = '/api/sites/' + id;
const base = '/s/' + id;
const $ = (x) => document.getElementById(x);
const el = (tag, text) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; return e; };

const promptEl = $('prompt');
let current = null; // last state from the server
let route = '/';
let busy = false;

function fillList(boxId, listId, items) {
  $(boxId).hidden = items.length === 0;
  $(listId).replaceChildren(...items.map((t) => el('li', t)));
}

function showStale() {
  $('stale').hidden = !current || !current.site || promptEl.value.trim() === (current.builtPrompt || '');
}

function showPreview() {
  const pages = current.site ? current.site.pages : [];
  if (!pages.some((p) => p.route === route)) route = '/';
  $('routes').replaceChildren(...pages.map((p) => {
    const b = el('button', p.route);
    b.title = p.title;
    if (p.route === route) b.setAttribute('aria-current', 'page');
    b.onclick = () => { route = p.route; showPreview(); };
    return b;
  }));
  $('open').hidden = pages.length === 0;
  $('open').href = base + route;
  $('preview').src = pages.length ? base + route : 'about:blank';
}

function showQuestions(questions) {
  $('questions-box').hidden = questions.length === 0;
  $('questions').replaceChildren(...questions.map((q) => {
    const box = el('div');
    box.className = 'q';
    box.dataset.question = q.question;
    const input = el('input');
    input.placeholder = 'Your answer';
    input.setAttribute('aria-label', q.question);
    const opts = el('div');
    opts.className = 'opts';
    for (const o of q.options) {
      const b = el('button', o);
      b.type = 'button';
      b.onclick = () => {
        input.value = o;
        for (const other of opts.children) other.setAttribute('aria-pressed', String(other === b));
      };
      opts.append(b);
    }
    input.oninput = () => { for (const b of opts.children) b.setAttribute('aria-pressed', 'false'); };
    box.append(el('p', q.question), opts, input);
    return box;
  }));
}

function show(state, replacePrompt) {
  current = state;
  if (replacePrompt) promptEl.value = state.prompt;
  showQuestions(state.questions);
  fillList('changes-box', 'changes', state.changes);
  fillList('warnings-box', 'warnings', state.warnings);
  $('history-box').hidden = state.versions.length === 0;
  $('history').replaceChildren(...state.versions.map((v) => {
    const li = el('li', v.createdAt + ' UTC · ' + (v.author === 'llm' ? 'edited by the model' : 'your version') + ' ');
    const b = el('button', 'Restore');
    b.title = v.prompt;
    b.onclick = () => { promptEl.value = v.prompt; save(); showStale(); promptEl.focus(); };
    li.append(b);
    return li;
  }));
  document.title = ((state.site && state.site.title) || 'Site prompt') + ' – flyweb';
  showPreview();
  showStale();
}

async function request(path, body) {
  const r = await fetch(api + path, body === undefined ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await r.json().catch(() => ({ error: 'The server sent an unreadable reply (HTTP ' + r.status + ').' }));
  if (!r.ok) throw new Error(data.error || 'HTTP ' + r.status);
  return data;
}

async function build(answers) {
  if (busy) return;
  if (!promptEl.value.trim()) { promptEl.focus(); return; }
  busy = true;
  clearTimeout(saveTimer);
  $('build').disabled = $('apply').disabled = true;
  $('error-box').hidden = true;
  const started = Date.now();
  const tick = setInterval(() => { $('status').textContent = 'Building… ' + Math.round((Date.now() - started) / 1000) + 's (a local model can take a few minutes)'; }, 1000);
  $('status').textContent = 'Building…';
  const sent = promptEl.value;
  try {
    const state = await request('/build', { prompt: sent, answers });
    // Typing during the build wins over the model's rewrite; the build is then simply stale.
    show(state, promptEl.value === sent);
    $('status').textContent = 'Built in ' + Math.round((Date.now() - started) / 1000) + 's';
  } catch (e) {
    $('error').textContent = e.message;
    $('error-box').hidden = false;
    $('status').textContent = '';
  } finally {
    clearInterval(tick);
    busy = false;
    $('build').disabled = $('apply').disabled = false;
  }
}

let saveTimer;
async function save() {
  if (busy) return;
  try {
    await request('/prompt', { prompt: promptEl.value });
    $('status').textContent = 'Saved';
  } catch (e) {
    $('status').textContent = 'Not saved: ' + e.message;
  }
}

promptEl.addEventListener('input', () => {
  showStale();
  $('status').textContent = '';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 800);
});
promptEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) build([]); });
$('build').onclick = () => build([]);
$('apply').onclick = () => {
  const answers = [...document.querySelectorAll('.q')]
    .map((q) => ({ question: q.dataset.question, answer: q.querySelector('input').value.trim() }))
    .filter((a) => a.answer);
  if (answers.length === 0) { const first = document.querySelector('.q input'); if (first) first.focus(); return; }
  build(answers);
};

request('').then((state) => show(state, true), (e) => {
  $('error').textContent = e.message;
  $('error-box').hidden = false;
});
