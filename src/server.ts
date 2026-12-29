import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { clarify, compileSite, MAX_PROMPT_CHARS } from './compile.ts';
import type { Answer } from './compile.ts';
import type { Db } from './db.ts';
import { designSite } from './design.ts';
import { LlmError } from './llm.ts';
import type { Chat } from './llm.ts';
import { noLog, timer } from './log.ts';
import type { Log } from './log.ts';
import { renderMessage, renderPage, renderSubmitted, SITE_CSP } from './render.ts';
import { normalizeRoute } from './spec.ts';
import type { Site } from './spec.ts';

export interface AppDeps { db: Db; chat: Chat; log?: Log }

const PUBLIC = new URL('../public/', import.meta.url);
const TYPES: Record<string, string> = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8' };
const MAX_BODY = 256 * 1024;
const UNBUILT: Site = { title: 'New site', dataSources: [], pages: [] };

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Res = http.ServerResponse;
const send = (res: Res, status: number, type: string, body: string, headers: Record<string, string> = {}) => {
  res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', ...headers });
  res.end(body);
};
const json = (res: Res, status: number, value: unknown) => send(res, status, 'application/json; charset=utf-8', JSON.stringify(value));
const html = (res: Res, status: number, body: string) => send(res, status, TYPES.html, body, { 'content-security-policy': SITE_CSP });

async function readBody(req: http.IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new HttpError(413, 'Request body too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function readJson(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readBody(req);
  if (!text) return {};
  try {
    const value: unknown = JSON.parse(text);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  } catch { /* reported below */ }
  throw new HttpError(400, 'The request body must be a JSON object.');
}

function promptFrom(body: Record<string, unknown>): string {
  if (typeof body.prompt !== 'string') throw new HttpError(400, 'A "prompt" string is required.');
  if (body.prompt.length > MAX_PROMPT_CHARS) throw new HttpError(400, 'The prompt is longer than ' + MAX_PROMPT_CHARS + ' characters.');
  return body.prompt;
}

function nonEmpty(prompt: string): string {
  if (!prompt.trim()) throw new HttpError(400, 'The prompt is empty.');
  return prompt.trim();
}

async function staticFile(res: Res, name: string): Promise<void> {
  const ext = name.split('.').pop() ?? '';
  if (!/^[\w-]+\.\w+$/.test(name) || !TYPES[ext]) throw new HttpError(404, 'Not found.');
  try {
    send(res, 200, TYPES[ext], await readFile(new URL(name, PUBLIC), 'utf8'));
  } catch {
    throw new HttpError(404, 'Not found.');
  }
}

export function createApp({ db, chat, log = noLog }: AppDeps): http.Server {
  const state = (id: string) => {
    const site = db.getSite(id);
    if (!site) throw new HttpError(404, 'No such site.');
    return { ...site, versions: db.versions(id) };
  };

  /** Logs the start, the end and any failure of a slow step. */
  async function logged<T>(name: string, step: () => Promise<T>): Promise<T> {
    const elapsed = timer();
    log(name + ': started');
    try {
      const result = await step();
      log(name + ': done in ' + elapsed());
      return result;
    } catch (e) {
      log(name + ': FAILED after ' + elapsed() + ': ' + (e instanceof Error ? e.message : String(e)));
      throw e;
    }
  }

  async function api(req: http.IncomingMessage, res: Res, parts: string[]): Promise<void> {
    const [, , id, action] = parts; // ['api', 'sites', id?, action?]
    if (parts[1] !== 'sites' || parts.length > 4) throw new HttpError(404, 'Not found.');
    const method = req.method;

    if (!id) {
      if (method === 'GET') {
        return json(res, 200, db.listSites().map((s) => ({ id: s.id, title: s.site?.title ?? '', prompt: s.prompt.slice(0, 160), built: !!s.site, updatedAt: s.updatedAt })));
      }
      if (method === 'POST') return json(res, 201, { id: db.createSite() });
    } else if (!action) {
      if (method === 'GET') return json(res, 200, state(id));
    } else if (action === 'prompt' && method === 'POST') {
      state(id);
      db.setPrompt(id, promptFrom(await readJson(req)));
      return json(res, 200, { ok: true });
    } else if (action === 'clarify' && method === 'POST') {
      state(id);
      const body = await readJson(req);
      const prompt = nonEmpty(promptFrom(body));
      const answers = (Array.isArray(body.answers) ? body.answers : []).flatMap((a: unknown): Answer[] => {
        const r = (a ?? {}) as Record<string, unknown>;
        return typeof r.question === 'string' && typeof r.answer === 'string' && r.answer.trim()
          ? [{ question: r.question.slice(0, 500), answer: r.answer.trim().slice(0, 1000) }] : [];
      });
      db.setPrompt(id, prompt);
      db.addVersion(id, 'user', prompt);
      // Answers refine the pending proposal, so earlier answers and edits are not lost between rounds.
      const pending = answers.length ? db.getSite(id)?.proposal : null;
      const result = await logged('clarify ' + id, () => clarify(chat, pending?.prompt ?? prompt, answers));
      const changes = [...(pending?.changes ?? []), ...result.changes];
      db.saveProposal(id, { ...result, changes, basedOn: prompt });
      log('clarify ' + id + ': ' + (result.prompt === prompt ? 'no edits proposed' : changes.length + ' edits awaiting approval') + ', ' + result.questions.length + ' questions');
      return json(res, 200, state(id));
    } else if (action === 'build' && method === 'POST') {
      // Compiles exactly the text it is given. Sending a proposal's text here is what approves it.
      const pending = state(id).proposal;
      const body = await readJson(req);
      const prompt = nonEmpty(promptFrom(body));
      const approved = pending?.prompt === prompt ? pending : null;
      // Save the text first so a failed build never loses it.
      db.setPrompt(id, prompt);
      db.addVersion(id, approved ? 'llm' : 'user', prompt, approved?.changes.join('\n'));
      const result = await logged('build ' + id, async () => {
        const compiled = await compileSite(chat, prompt);
        if (body.generateDesign !== true) return { ...compiled, design: null };
        const { design, warnings } = await designSite(chat, compiled.site, prompt);
        return { site: compiled.site, design, warnings: [...compiled.warnings, ...warnings] };
      });
      db.saveBuild(id, { ...result, prompt, changes: approved?.changes ?? [], questions: approved?.questions ?? [] });
      log('build ' + id + ': pages ' + result.site.pages.map((p) => p.route).join(' ') + ', ' + (result.design ? 'generated' : 'standard') + ' design, ' + result.warnings.length + ' repairs');
      for (const w of result.warnings) log('build ' + id + ': repair: ' + w);
      return json(res, 200, state(id));
    }
    throw new HttpError(405, 'Method not allowed.');
  }

  /** Serves a compiled site. No LLM is involved here: pages come straight from the stored spec. */
  async function hosted(req: http.IncomingMessage, res: Res, id: string, rest: string | undefined): Promise<void> {
    const record = db.getSite(id);
    if (!record) throw new HttpError(404, 'No such site.');
    const base = '/s/' + id;
    if (rest === undefined) return send(res, 308, 'text/plain', '', { location: base + '/' });
    const site = record.site;
    // The editor uses _design=standard to compare the two designs of one build.
    const standard = new URL(req.url ?? '/', 'http://localhost').searchParams.get('_design') === 'standard';
    const design = standard ? null : record.design;
    if (!site) return html(res, 200, renderMessage(UNBUILT, base, 'Not built yet', '<p>This site has a prompt but has not been built.</p>'));

    if (rest === '_submit') {
      if (req.method !== 'POST') throw new HttpError(405, 'Method not allowed.');
      const values = [...new URLSearchParams(await readBody(req))];
      const formTitle = values.find(([k]) => k === '_form')?.[1] ?? '';
      return html(res, 200, renderSubmitted(site, base, formTitle, values.filter(([k]) => !k.startsWith('_')), design));
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
    const page = site.pages.find((p) => p.route === normalizeRoute(rest));
    if (!page) return html(res, 404, renderMessage(site, base, 'Page not found', '<p>This site has no page at this address.</p>', design));
    return html(res, 200, renderPage(site, page, base, design));
  }

  async function route(req: http.IncomingMessage, res: Res): Promise<void> {
    const path = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
    const parts = path.split('/').filter(Boolean);
    if (parts[0] === 'api') return api(req, res, parts);
    if (parts[0] === 's' && parts[1]) {
      const prefix = '/s/' + parts[1];
      return hosted(req, res, parts[1], path.length > prefix.length ? path.slice(prefix.length + 1) : undefined);
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed.');
    if (parts.length === 0) return staticFile(res, 'index.html');
    if (parts[0] === 'edit' && parts.length === 2) return staticFile(res, 'editor.html');
    if (parts[0] === 'assets' && parts.length === 2) return staticFile(res, parts[1]);
    throw new HttpError(404, 'Not found.');
  }

  return http.createServer((req, res) => {
    const elapsed = timer();
    // The path only: query strings and bodies can hold visitors' form data.
    const target = req.method + ' ' + (req.url ?? '/').split('?')[0];
    res.on('close', () => log(target + ' ' + (res.writableFinished ? res.statusCode : 'connection closed early') + ' ' + elapsed()));
    route(req, res).catch((e: unknown) => {
      if (res.headersSent) return res.destroy();
      if (e instanceof HttpError) return json(res, e.status, { error: e.message });
      if (e instanceof LlmError) return json(res, 502, { error: e.message });
      if (e instanceof URIError) return json(res, 400, { error: 'Malformed URL.' });
      console.error(e);
      json(res, 500, { error: e instanceof Error ? e.message : 'Internal error.' });
    });
  });
}
