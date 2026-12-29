// Storage. Everything is keyed by site id so many owners' sites can live in one database.
import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import type { Proposal, Question } from './compile.ts';
import type { Design } from './design.ts';
import type { Site } from './spec.ts';

export interface SiteRecord {
  id: string;
  /** The live document, as last saved. */
  prompt: string;
  /** The prompt text the current spec was compiled from; differs from prompt when there are unbuilt edits. */
  builtPrompt: string | null;
  site: Site | null;
  /** Generated HTML and CSS for site, or null when it has the standard design. */
  design: Design | null;
  questions: Question[];
  changes: string[];
  warnings: string[];
  /** The model's rewrite awaiting approval; null once the prompt no longer matches the text it was made from. */
  proposal: Proposal | null;
  updatedAt: string;
}
export interface PromptVersion { id: number; author: 'user' | 'llm'; note: string; prompt: string; createdAt: string }

export interface BuildResult { prompt: string; site: Site; design: Design | null; changes: string[]; questions: Question[]; warnings: string[] }

type Row = Record<string, unknown>;

export function openDb(path: string) {
  const db = new DatabaseSync(path);
  db.exec([
    'PRAGMA journal_mode = WAL;',
    'CREATE TABLE IF NOT EXISTS sites (',
    '  id TEXT PRIMARY KEY, prompt TEXT NOT NULL, built_prompt TEXT, spec TEXT,',
    "  questions TEXT NOT NULL DEFAULT '[]', changes TEXT NOT NULL DEFAULT '[]', warnings TEXT NOT NULL DEFAULT '[]',",
    "  created_at TEXT NOT NULL DEFAULT (datetime('now')), updated_at TEXT NOT NULL DEFAULT (datetime('now')));",
    'CREATE TABLE IF NOT EXISTS prompt_versions (',
    '  id INTEGER PRIMARY KEY AUTOINCREMENT, site_id TEXT NOT NULL REFERENCES sites(id), author TEXT NOT NULL,',
    "  note TEXT NOT NULL DEFAULT '', prompt TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now')));",
    'CREATE INDEX IF NOT EXISTS prompt_versions_site ON prompt_versions(site_id, id);',
  ].join('\n'));
  // Columns added after the first release, for databases that lack them.
  const columns = db.prepare('PRAGMA table_info(sites)').all().map((col) => (col as Row).name);
  for (const name of ['proposal', 'design']) {
    if (!columns.includes(name)) db.exec('ALTER TABLE sites ADD COLUMN ' + name + ' TEXT');
  }

  const liveProposal = (r: Row): Proposal | null => {
    const p = r.proposal ? (JSON.parse(r.proposal as string) as Proposal) : null;
    return p && p.basedOn.trim() === (r.prompt as string).trim() ? p : null;
  };

  const toRecord = (r: Row): SiteRecord => ({
    id: r.id as string,
    prompt: r.prompt as string,
    builtPrompt: r.built_prompt as string | null,
    site: r.spec ? (JSON.parse(r.spec as string) as Site) : null,
    design: r.design ? (JSON.parse(r.design as string) as Design) : null,
    questions: JSON.parse(r.questions as string),
    changes: JSON.parse(r.changes as string),
    warnings: JSON.parse(r.warnings as string),
    proposal: liveProposal(r),
    updatedAt: r.updated_at as string,
  });

  const api = {
    close: () => db.close(),

    createSite(prompt = ''): string {
      const id = randomBytes(6).toString('hex');
      db.prepare('INSERT INTO sites (id, prompt) VALUES (?, ?)').run(id, prompt);
      return id;
    },

    getSite(id: string): SiteRecord | null {
      const row = db.prepare('SELECT * FROM sites WHERE id = ?').get(id) as Row | undefined;
      return row ? toRecord(row) : null;
    },

    listSites(): SiteRecord[] {
      return (db.prepare('SELECT * FROM sites ORDER BY updated_at DESC, rowid DESC').all() as Row[]).map(toRecord);
    },

    /** Saves the live document without building. */
    setPrompt(id: string, prompt: string): void {
      db.prepare("UPDATE sites SET prompt = ?, updated_at = datetime('now') WHERE id = ?").run(prompt, id);
    },

    /** Appends to the prompt's history unless the text is the same as the newest entry. */
    addVersion(siteId: string, author: 'user' | 'llm', prompt: string, note = ''): void {
      const last = db.prepare('SELECT prompt FROM prompt_versions WHERE site_id = ? ORDER BY id DESC LIMIT 1').get(siteId) as Row | undefined;
      if (last?.prompt === prompt) return;
      db.prepare('INSERT INTO prompt_versions (site_id, author, note, prompt) VALUES (?, ?, ?, ?)').run(siteId, author, note, prompt);
    },

    versions(siteId: string): PromptVersion[] {
      const rows = db.prepare('SELECT * FROM prompt_versions WHERE site_id = ? ORDER BY id DESC LIMIT 50').all(siteId) as Row[];
      return rows.map((r) => ({ id: r.id as number, author: r.author as 'user' | 'llm', note: r.note as string, prompt: r.prompt as string, createdAt: r.created_at as string }));
    },

    /** Stores the model's rewrite beside the owner's text, which is left alone. */
    saveProposal(id: string, p: Proposal): void {
      db.prepare('UPDATE sites SET proposal = ? WHERE id = ?').run(JSON.stringify(p), id);
    },

    /** Leaves prompt alone: the owner may have edited it while the build ran. */
    saveBuild(id: string, b: BuildResult): void {
      db.prepare("UPDATE sites SET built_prompt = ?, spec = ?, design = ?, questions = ?, changes = ?, warnings = ?, proposal = NULL, updated_at = datetime('now') WHERE id = ?")
        .run(b.prompt, JSON.stringify(b.site), b.design && JSON.stringify(b.design), JSON.stringify(b.questions), JSON.stringify(b.changes), JSON.stringify(b.warnings), id);
    },
  };
  return api;
}

export type Db = ReturnType<typeof openDb>;
