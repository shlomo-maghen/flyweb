'use strict';
const id = location.pathname.split('/').pop();
const api = '/api/sites/' + id;
const base = '/s/' + id;
const $ = (x) => document.getElementById(x);
const el = (tag, text) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; return e; };

const promptEl = $('prompt');
// The clarify step is switched off for now: Build uses the prompt exactly as written. Set to true to bring it back.
const CLARIFY = false;
let current = null; // last state from the server
let route = '/';
let busy = false;
let settled = ''; // text that may be built without asking for suggestions
const actions = ['build', 'apply', 'approve', 'keep'];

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
  $('design').hidden = !current.design;
  const url = base + route + (current.design && $('design').value ? '?_design=' + $('design').value : '');
  $('open').hidden = pages.length === 0;
  $('open').href = url;
  $('preview').src = pages.length ? url : 'about:blank';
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

/** The pending proposal, unless the owner has edited the text it was made from. */
function pending() {
  const p = CLARIFY && current && current.proposal;
  return p && p.basedOn.trim() === promptEl.value.trim() ? p : null;
}

function showProposal() {
  const p = pending();
  const edited = !!p && p.prompt !== p.basedOn;
  $('proposal-box').hidden = $('approve').hidden = !edited;
  $('decide-box').hidden = !p;
  $('proposal').textContent = edited ? p.prompt : '';
  $('proposal-changes').replaceChildren(...(edited ? p.changes : []).map((t) => el('li', t)));
}

function show(state) {
  current = state;
  showProposal();
  const p = pending();
  showQuestions(p ? p.questions : CLARIFY ? state.questions : []);
  fillList('changes-box', 'changes', state.changes);
  fillList('warnings-box', 'warnings', state.warnings);
  $('history-box').hidden = state.versions.length === 0;
  $('history').replaceChildren(...state.versions.map((v) => {
    const li = el('li', v.createdAt + ' UTC · ' + (v.author === 'llm' ? 'edited by the model' : 'your version') + ' ');
    const b = el('button', 'Restore');
    b.title = v.prompt;
    b.onclick = () => { promptEl.value = v.prompt; save(); showStale(); showProposal(); promptEl.focus(); };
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

/** Runs one slow server step. Only the server's reply decides what is shown; the owner's text is never replaced here. */
async function run(label, path, body) {
  if (busy) return null;
  busy = true;
  clearTimeout(saveTimer);
  for (const b of actions) $(b).disabled = true;
  $('error-box').hidden = true;
  const started = Date.now();
  const seconds = () => Math.round((Date.now() - started) / 1000) + 's';
  const tick = setInterval(() => { $('status').textContent = label + '… ' + seconds() + ' (a local model can take a few minutes)'; }, 1000);
  $('status').textContent = label + '…';
  let state = null;
  try {
    state = await request(path, body);
    show(state);
    $('status').textContent = 'Done in ' + seconds();
  } catch (e) {
    $('error').textContent = e.message;
    $('error-box').hidden = false;
    $('status').textContent = '';
  } finally {
    clearInterval(tick);
    busy = false;
    for (const b of actions) $(b).disabled = false;
  }
  // Autosave is paused while busy, so catch up on anything typed meanwhile.
  if (promptEl.value !== body.prompt) save();
  return state;
}

/** Asks for suggested edits. Builds directly only when the model has no edits and no questions. */
async function check(answers) {
  const sent = promptEl.value;
  if (!sent.trim()) { promptEl.focus(); return; }
  const state = await run('Checking your prompt', '/clarify', { prompt: sent, answers });
  if (!state || promptEl.value !== sent) return;
  const p = state.proposal;
  if (p && p.prompt === state.prompt && p.questions.length === 0) return build();
  if (p) $('status').textContent = 'Waiting for your decision below';
}

/** Builds exactly the text in the editor. */
function build() {
  if (busy) return;
  if (!promptEl.value.trim()) { promptEl.focus(); return; }
  settled = promptEl.value.trim();
  return run('Building', '/build', { prompt: promptEl.value, generateDesign: $('generate').checked });
}

/** Text the owner has already decided on (approved, kept or built) is not sent for suggestions again. */
function start() {
  if (busy) return;
  return !CLARIFY || (promptEl.value.trim() && promptEl.value.trim() === settled) ? build() : check([]);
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
  showProposal();
  $('status').textContent = '';
  clearTimeout(saveTimer);
  saveTimer = setTimeout(save, 800);
});
promptEl.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) start(); });
$('build').onclick = start;
$('keep').onclick = build;
$('design').onchange = showPreview;
$('generate').checked = localStorage.getItem('flyweb-generate') === '1';
$('generate').onchange = () => localStorage.setItem('flyweb-generate', $('generate').checked ? '1' : '');
$('approve').onclick = () => {
  const p = pending();
  if (busy || !p) return;
  promptEl.value = p.prompt;
  build();
};
$('apply').onclick = () => {
  const answers = [...document.querySelectorAll('.q')]
    .map((q) => ({ question: q.dataset.question, answer: q.querySelector('input').value.trim() }))
    .filter((a) => a.answer);
  if (answers.length === 0) { const first = document.querySelector('.q input'); if (first) first.focus(); return; }
  check(answers);
};

request('').then((state) => { promptEl.value = state.prompt; settled = state.builtPrompt || ''; show(state); }, (e) => {
  $('error').textContent = e.message;
  $('error-box').hidden = false;
});
