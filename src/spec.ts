// The site spec: what the LLM produces from a site prompt, and what the renderer consumes.
// Every property is required (empty string / empty array when unused) so the same JSON schema
// works with strict structured output on any provider.

export const SECTION_TYPES = ['heading', 'text', 'links', 'slideshow', 'gallery', 'info', 'form'] as const;
export const DATA_KINDS = ['images', 'hours', 'phone', 'email', 'address', 'text', 'submissions'] as const;
export const FIELD_TYPES = ['text', 'tel', 'email', 'number', 'date', 'time', 'textarea', 'select', 'checkbox'] as const;

export type SectionType = (typeof SECTION_TYPES)[number];
export type DataKind = (typeof DATA_KINDS)[number];
export type FieldType = (typeof FIELD_TYPES)[number];

/** Content the prompt refers to but does not contain. Rendered as a placeholder for now. */
export interface DataSource { id: string; kind: DataKind; description: string }
export interface Link { label: string; href: string }
export interface Field { name: string; label: string; type: FieldType; required: boolean; options: string[] }
export interface Section {
  type: SectionType;
  text: string;
  links: Link[];
  data: string;
  fields: Field[];
  submitLabel: string;
}
export interface Page { route: string; title: string; sections: Section[] }
export interface Site { title: string; dataSources: DataSource[]; pages: Page[] }

const obj = (properties: Record<string, object>) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const string = { type: 'string' };
const list = (items: object) => ({ type: 'array', items });

export const siteSchema = obj({
  title: string,
  dataSources: list(obj({ id: string, kind: { type: 'string', enum: DATA_KINDS }, description: string })),
  pages: list(obj({
    route: string,
    title: string,
    sections: list(obj({
      type: { type: 'string', enum: SECTION_TYPES },
      text: string,
      links: list(obj({ label: string, href: string })),
      data: string,
      fields: list(obj({
        name: string, label: string, type: { type: 'string', enum: FIELD_TYPES },
        required: { type: 'boolean' }, options: list(string),
      })),
      submitLabel: string,
    })),
  })),
});

type Rec = Record<string, unknown>;
const str = (v: unknown, max = 4000): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});
const oneOf = <T extends string>(v: unknown, allowed: readonly T[]): T | undefined =>
  allowed.find((a) => a === v);
export const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/** "/Reserve a Table/" -> "/reserve-a-table". No segment can start with "_", which the server reserves. */
export function normalizeRoute(v: string): string {
  return '/' + v.split(/[?#]/)[0].split('/').map(slug).filter(Boolean).join('/');
}

function inferInfoKind(hint: string): DataKind {
  if (/hour|open|schedule/i.test(hint)) return 'hours';
  if (/phone|tel|call|number/i.test(hint)) return 'phone';
  if (/mail/i.test(hint)) return 'email';
  if (/address|location|where|find us/i.test(hint)) return 'address';
  return 'text';
}

/**
 * LLM output is untrusted. This turns whatever came back into a valid Site (or throws if there is
 * nothing usable), and reports everything it had to repair.
 */
export function normalizeSite(raw: unknown): { site: Site; warnings: string[] } {
  const warnings: string[] = [];
  const root = rec(raw);

  // Pass 1: routes, so links can be checked against them.
  const drafts: { page: Page; rawSections: unknown[] }[] = [];
  for (const p of arr(root.pages).slice(0, 30).map(rec)) {
    const route = normalizeRoute(str(p.route) || str(p.title));
    if (drafts.some((d) => d.page.route === route)) {
      warnings.push('Two pages wanted the route ' + route + '; the second was dropped.');
      continue;
    }
    const title = str(p.title, 200) || (route === '/' ? 'Home' : route.slice(1).replace(/[-/]+/g, ' '));
    drafts.push({ page: { route, title, sections: [] }, rawSections: arr(p.sections).slice(0, 40) });
  }
  if (drafts.length === 0) throw new Error('The model returned a site with no pages.');

  const aliases = new Map<string, string>();
  if (!drafts.some((d) => d.page.route === '/')) {
    const first = drafts[0].page;
    warnings.push('No home page was defined; ' + first.route + ' is served as the home page.');
    aliases.set(first.route, '/');
    first.route = '/';
  }
  const routes = new Set(drafts.map((d) => d.page.route));

  const declared = new Map<string, DataSource>();
  for (const d of arr(root.dataSources).map(rec)) {
    const id = slug(str(d.id, 60));
    const kind = oneOf(d.kind, DATA_KINDS);
    if (id && kind && !declared.has(id)) declared.set(id, { id, kind, description: str(d.description, 300) });
  }
  const used = new Map<string, DataSource>();
  /** Returns the id of a data source of an acceptable kind, creating one when the model's reference is unusable. */
  const source = (ref: unknown, fallbackId: string, accept: (k: DataKind) => boolean, fallbackKind: DataKind, description: string): string => {
    let id = slug(str(ref, 60)) || fallbackId;
    let found = used.get(id) ?? declared.get(id);
    if (found && !accept(found.kind)) {
      id = id + '-' + fallbackKind;
      found = used.get(id);
    }
    if (!found) found = { id, kind: fallbackKind, description };
    used.set(id, found);
    return id;
  };

  const resolveHref = (v: string): string | null => {
    if (/^(https?:\/\/|mailto:|tel:)/i.test(v)) return v;
    const route = normalizeRoute(v);
    const final = aliases.get(route) ?? route;
    return routes.has(final) ? final : null;
  };

  const blank = (type: SectionType): Section => ({ type, text: '', links: [], data: '', fields: [], submitLabel: '' });

  const section = (rawSection: unknown, page: Page): Section | null => {
    const s = rec(rawSection);
    const type = oneOf(s.type, SECTION_TYPES);
    if (!type) {
      warnings.push(page.route + ': unknown section type ' + JSON.stringify(s.type) + ' was dropped.');
      return null;
    }
    const out = blank(type);
    const text = str(s.text);
    switch (type) {
      case 'heading':
      case 'text':
        out.text = text;
        return text ? out : null;
      case 'links':
        for (const l of arr(s.links).slice(0, 20).map(rec)) {
          const label = str(l.label, 100);
          const href = resolveHref(str(l.href, 500));
          if (label && href) out.links.push({ label, href });
          else warnings.push(page.route + ': link ' + JSON.stringify(label || l.href) + ' points at no page of this site and was dropped.');
        }
        return out.links.length ? out : null;
      case 'slideshow':
      case 'gallery':
        out.text = text;
        out.data = source(s.data, 'photos', (k) => k === 'images', 'images', text || 'Photos');
        return out;
      case 'info': {
        const hint = str(s.data) + ' ' + text;
        out.text = text;
        out.data = source(s.data, slug(text) || 'info', (k) => k !== 'images' && k !== 'submissions', inferInfoKind(hint), text);
        return out;
      }
      case 'form': {
        const names = new Set<string>();
        for (const f of arr(s.fields).slice(0, 30).map(rec)) {
          const label = str(f.label, 100) || str(f.name, 100);
          let name = slug(str(f.name, 60) || label).replace(/-/g, '_');
          if (!label || !name) continue;
          while (names.has(name)) name += '_2';
          names.add(name);
          const options = arr(f.options).map((o) => str(o, 100)).filter(Boolean).slice(0, 50);
          let fieldType = oneOf(f.type, FIELD_TYPES) ?? 'text';
          if (fieldType === 'select' && options.length === 0) fieldType = 'text';
          out.fields.push({ name, label, type: fieldType, required: f.required === true, options: fieldType === 'select' ? options : [] });
        }
        if (out.fields.length === 0) {
          warnings.push(page.route + ': a form with no fields was dropped.');
          return null;
        }
        out.text = text;
        out.submitLabel = str(s.submitLabel, 60) || 'Submit';
        out.data = source(s.data, (slug(text) || slug(page.title) || 'form') + '-submissions', (k) => k === 'submissions', 'submissions', 'Submissions of the form on ' + page.route);
        return out;
      }
    }
  };

  for (const d of drafts) {
    for (const rawSection of d.rawSections) {
      const s = section(rawSection, d.page);
      if (s) d.page.sections.push(s);
    }
  }

  const pages = drafts.map((d) => d.page);
  const title = str(root.title, 200) || pages[0].title || 'Untitled site';
  return { site: { title, dataSources: [...used.values()], pages }, warnings };
}
