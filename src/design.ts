// Generated design: site spec -> one HTML pass per page -> selector table -> one CSS pass per site.
// Model output is untrusted here too. cleanHtml and cleanCss rebuild it from an allowlist.
import { readFileSync } from 'node:fs';
import type { Chat } from './llm.ts';
import { esc, renderBody } from './render.ts';
import { normalizeRoute } from './spec.ts';
import type { Page, Section, Site } from './spec.ts';

/** pages maps a route to cleaned HTML with site-relative links and {{markers}} for components. */
export interface Design { css: string; pages: Record<string, string> }

const promptFile = (name: string) => readFileSync(new URL('../prompts/' + name, import.meta.url), 'utf8');
const HTML_SYSTEM = promptFile('html.md');
const CSS_SYSTEM = promptFile('css.md');
const MAX_HTML = 40_000;

type Rec = Record<string, unknown>;
const rec = (v: unknown): Rec => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Rec) : {});

// ---- HTML pass ----

const htmlSchema = { type: 'object', properties: { html: { type: 'string' } }, required: ['html'], additionalProperties: false };

const COMPONENTS: readonly Section['type'][] = ['slideshow', 'gallery', 'info', 'form'];
/** The marker for a section the server renders, or '' for one the model writes itself. */
const marker = (s: Section, i: number): string => (COMPONENTS.includes(s.type) ? '{{' + s.type + '-' + i + '}}' : '');

function plan(site: Site, page: Page): string {
  const lines = page.sections.map((s, i) => {
    const n = i + 1 + '. ';
    const about = s.text || site.dataSources.find((d) => d.id === s.data)?.description || '';
    switch (s.type) {
      case 'links': return n + 'links: ' + s.links.map((l) => JSON.stringify(l.label) + ' to ' + l.href).join(', ');
      case 'heading':
      case 'text': return n + s.type + ': ' + s.text;
      case 'form': return n + marker(s, i) + ' form: ' + about;
      case 'info': return n + marker(s, i) + ' information: ' + about;
      default: return n + marker(s, i) + ' photos: ' + about;
    }
  });
  return 'SITE: ' + site.title + '\nPAGE: ' + page.route + ' (' + page.title + ')\nSECTIONS:\n' + lines.join('\n');
}

const TAGS = new Set('section article aside div header footer nav h1 h2 h3 h4 p span strong em small ul ol li dl dt dd a blockquote figure figcaption br hr'.split(' '));
const VOID = new Set(['br', 'hr']);
/** Elements that cannot contain a block element: a browser would close them early and break the nesting. */
const TEXT_ONLY = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'span', 'strong', 'em', 'small', 'a']);
const INLINE = new Set(['span', 'strong', 'em', 'small', 'a', 'br']);
const TAG = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:[^<>"']|"[^"]*"|'[^']*')*)>/y;

const attr = (attrs: string, name: string): string => {
  const m = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i').exec(attrs);
  return m ? m[1] ?? m[2] ?? m[3] ?? '' : '';
};
const escText = (s: string): string => s.replace(/&(?!(?:[a-zA-Z]{2,10}|#\d{1,6});)/g, '&amp;').replace(/[<>"']/g, esc);
const visible = (html: string): string => html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

/** Rebuilds the model's HTML from allowed tags and attributes, balanced, with every component and link of the plan. */
export function cleanHtml(raw: string, page: Page): { html: string; warnings: string[] } {
  const warnings: string[] = [];
  const src = raw.slice(0, MAX_HTML).replace(/<!--[\s\S]*?(?:-->|$)/g, '').replace(/<(script|style|template|svg|iframe|object)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const markers = new Set(page.sections.map(marker).filter(Boolean));
  const links = page.sections.flatMap((s) => (s.type === 'links' ? s.links : []));
  const allowedHrefs = new Set(links.map((l) => l.href));
  const usedHrefs = new Set<string>();
  const usedMarkers = new Set<string>();
  const stack: string[] = [];
  let out = '';

  const closeTo = (depth: number) => { while (stack.length > depth) out += '</' + stack.pop() + '>'; };
  const closeTextOnly = () => { const i = stack.findIndex((t) => TEXT_ONLY.has(t)); if (i >= 0) closeTo(i); };
  const text = (s: string) => {
    for (const part of s.split(/(\{\{[^{}]*\}\})/)) {
      if (!part.startsWith('{{')) { out += escText(part); continue; }
      const m = '{{' + part.slice(2, -2).trim() + '}}';
      if (!markers.has(m) || usedMarkers.has(m)) continue;
      closeTextOnly();
      usedMarkers.add(m);
      out += m;
    }
  };

  let i = 0;
  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt < 0) { text(src.slice(i)); break; }
    text(src.slice(i, lt));
    TAG.lastIndex = lt;
    const m = TAG.exec(src);
    if (!m) {
      // A malformed tag is dropped up to its end; any other "<" is text.
      const end = /^<\/?[a-zA-Z]/.test(src.slice(lt, lt + 3)) ? src.indexOf('>', lt) : -1;
      if (end < 0) out += '&lt;';
      i = end < 0 ? lt + 1 : end + 1;
      continue;
    }
    i = TAG.lastIndex;
    const tag = m[2].toLowerCase();
    if (!TAGS.has(tag)) continue;
    if (m[1]) {
      const open = stack.lastIndexOf(tag);
      if (open >= 0) closeTo(open);
      continue;
    }
    if (!INLINE.has(tag)) closeTextOnly();
    let attrs = '';
    // The g- prefix keeps the model's classes apart from those of the built-in components.
    const classes = attr(m[3], 'class').toLowerCase().split(/\s+/).filter((c) => /^[a-z][a-z0-9-]{0,40}$/.test(c)).slice(0, 4);
    if (classes.length) attrs += ' class="' + classes.map((c) => 'g-' + c).join(' ') + '"';
    if (tag === 'a') {
      const given = attr(m[3], 'href').trim();
      const href = allowedHrefs.has(given) ? given : normalizeRoute(given);
      if (!given || !allowedHrefs.has(href) || stack.includes('a')) continue; // keeps the label as plain text
      usedHrefs.add(href);
      attrs += ' href="' + esc(href) + '"';
    }
    out += '<' + tag + attrs + '>';
    if (!VOID.has(tag)) stack.push(tag);
  }
  closeTo(0);

  // Whatever the model left out still has to be on the page.
  const missingLinks = links.filter((l) => !usedHrefs.has(l.href));
  if (missingLinks.length) {
    out += '<nav class="g-more-links">' + missingLinks.map((l) => '<a href="' + esc(l.href) + '">' + esc(l.label) + '</a>').join(' ') + '</nav>';
    warnings.push(page.route + ': the generated HTML left out ' + missingLinks.length + ' link(s); added at the end.');
  }
  for (const m of markers) {
    if (usedMarkers.has(m)) continue;
    out += '<section>' + m + '</section>';
    warnings.push(page.route + ': the generated HTML left out ' + m.slice(2, -2) + '; added at the end.');
  }
  const shown = visible(out).toLowerCase();
  for (const s of page.sections) {
    if (s.type !== 'heading' && s.type !== 'text') continue;
    const wanted = visible(escText(s.text)).toLowerCase();
    if (!shown.includes(wanted)) warnings.push(page.route + ': the generated HTML changed or left out the text ' + JSON.stringify(s.text.slice(0, 60)) + '.');
  }
  if (page.route !== '/' && !/<h1[ >]/.test(out)) out = '<h1>' + esc(page.title) + '</h1>' + out;
  return { html: out, warnings };
}

// ---- Selector table ----

export interface SelectorRow { selector: string; count: number; inside: string; text: string }

const SKIP = new Set(['br', 'hr', 'option', 'img', 'script', 'span', 'strong', 'em', 'small', 'tr', 'tbody']);
const MAX_ROWS = 60;

/** Lists the elements of the rendered pages once each, so the CSS pass sees every selector without loading any page. */
export function selectorTable(bodies: string[]): SelectorRow[] {
  const rows = new Map<string, SelectorRow>();
  const add = (selector: string, inside: string, text: string) => {
    const row = rows.get(selector);
    if (row) row.count++;
    else rows.set(selector, { selector, count: 1, inside, text });
  };
  add('body', '', '');
  add('header.site', 'body', '');
  add('header.site a', 'header.site', '');
  add('main', 'body', '');
  for (const body of bodies) {
    // scope is the nearest element with a class; hidden marks the inner parts of the slideshow, which must keep working.
    const stack: { tag: string; scope: string; hidden: boolean }[] = [{ tag: '', scope: 'main', hidden: false }];
    for (const m of body.matchAll(/<(\/?)([a-z][a-z0-9]*)((?:[^>"']|"[^"]*"|'[^']*')*)>([^<]*)/g)) {
      const [, close, tag, attrs, after] = m;
      if (close) {
        const open = stack.findLastIndex((s) => s.tag === tag);
        if (open > 0) stack.length = open;
        continue;
      }
      const parent = stack[stack.length - 1];
      const classes = attr(attrs, 'class').split(/\s+/).filter((c) => c && c !== 'badge' && c !== 'check');
      const own = classes.length ? classes.map((c) => '.' + c) : SKIP.has(tag) || attr(attrs, 'type') === 'hidden' ? [] : [parent.scope + ' ' + tag];
      if (!parent.hidden) {
        for (const selector of own) {
          add(selector, parent.scope, after.replace(/\s+/g, ' ').trim().slice(0, 40));
          if (tag === 'a' || classes.includes('button')) add(selector + ':hover', parent.scope, '');
        }
      }
      if (!['br', 'hr', 'img', 'input'].includes(tag)) {
        stack.push({ tag, scope: classes.length ? '.' + classes[0] : parent.scope, hidden: parent.hidden || classes.includes('slideshow') });
      }
    }
  }
  return [...rows.values()].slice(0, MAX_ROWS);
}

const formatTable = (rows: SelectorRow[]): string =>
  'selector | count | inside | text\n' + rows.map((r) => [r.selector, r.count, r.inside, r.text].join(' | ').trimEnd()).join('\n');

// ---- CSS pass ----

const COLORS = ['bg', 'fg', 'muted', 'line', 'accent', 'accentFg'] as const;
const string = { type: 'string' };
const cssSchema = (selectors: string[]) => ({
  type: 'object',
  properties: {
    palette: { type: 'object', properties: Object.fromEntries(COLORS.map((c) => [c, string])), required: [...COLORS], additionalProperties: false },
    rules: {
      type: 'array',
      items: { type: 'object', properties: { selector: { type: 'string', enum: selectors }, css: string }, required: ['selector', 'css'], additionalProperties: false },
    },
  },
  required: ['palette', 'rules'],
  additionalProperties: false,
});

const PROPERTY = /^(color|background(-color|-image)?|border(-[a-z-]+)?|margin(-[a-z-]+)?|padding(-[a-z-]+)?|font(-[a-z-]+)?|letter-spacing|line-height|text-(align|decoration(-[a-z]+)?|transform|shadow|wrap)|display|flex(-[a-z]+)?|grid-(template-columns|column|auto-flow)|gap|row-gap|column-gap|(justify|align|place)-(content|items|self)|(min-|max-)?width|min-height|box-shadow|transition|aspect-ratio|list-style(-type)?|opacity)$/;

function balanced(v: string): boolean {
  let depth = 0;
  for (const c of v) { if (c === '(') depth++; if (c === ')' && --depth < 0) return false; }
  return depth === 0 && v.split('"').length % 2 === 1 && v.split("'").length % 2 === 1;
}

/** Keeps harmless declarations. Nothing kept can load a URL, leave its rule, or hide or overlay content. */
function cleanDeclarations(css: string): string[] {
  return css.split(';').flatMap((d) => {
    const colon = d.indexOf(':');
    const prop = d.slice(0, colon).trim().toLowerCase();
    const value = d.slice(colon + 1).replace(/!\s*important/gi, '').replace(/\s+/g, ' ').trim();
    if (colon < 1 || !PROPERTY.test(prop) || !value || value.length > 200) return [];
    if (!/^[\w\s.,%#()+*\/'"-]+$/.test(value) || /\/\*|\*\/|\b(url|image|image-set|src|attr|expression)\s*\(/i.test(value) || !balanced(value)) return [];
    if (prop === 'display' && !/^(block|inline-block|flex|inline-flex|grid|inline-grid)$/i.test(value)) return [];
    if (prop === 'opacity' && !(Number(value) >= 0.6)) return [];
    if (prop.startsWith('margin') && /(^|\s)-/.test(value)) return [];
    if (prop.startsWith('font') && /(^|\s)0(\D|$)/.test(value) && !/(^|\s)0?\.\d/.test(value)) return [];
    return [prop + ': ' + value];
  });
}

function hex(v: unknown, fallback: string): string {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  return /^#[0-9a-f]{3}$/.test(s) ? '#' + [...s.slice(1)].map((c) => c + c).join('') : fallback;
}
function luminance(color: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
/** The color itself if it is readable on the background, otherwise near-black or white. */
const readable = (color: string, on: string, min: number): string =>
  contrast(color, on) >= min ? color : contrast('#ffffff', on) > contrast('#1a1a1a', on) ? '#ffffff' : '#1a1a1a';

export function cleanCss(raw: unknown, selectors: string[]): { css: string; warnings: string[] } {
  const root = rec(raw);
  const p = rec(root.palette);
  const bg = hex(p.bg, '#ffffff');
  const accent = readable(hex(p.accent, '#1f5f4a'), bg, 3);
  const vars = {
    '--bg': bg,
    '--fg': readable(hex(p.fg, '#1d1d1f'), bg, 4.5),
    '--muted': readable(hex(p.muted, '#6b6b70'), bg, 4.5),
    '--line': hex(p.line, '#d9d9de'),
    '--accent': accent,
    '--accent-fg': readable(hex(p.accentFg, '#ffffff'), accent, 4.5),
    'color-scheme': luminance(bg) < 0.18 ? 'dark' : 'light',
  };
  const known = new Set(selectors);
  const rules = new Map<string, string[]>();
  let dropped = 0;
  for (const r of (Array.isArray(root.rules) ? root.rules : []).slice(0, 200).map(rec)) {
    const selector = typeof r.selector === 'string' ? r.selector.trim() : '';
    const given = typeof r.css === 'string' ? r.css : '';
    if (!known.has(selector)) { dropped++; continue; }
    const kept = cleanDeclarations(given);
    dropped += given.split(';').filter((d) => d.trim()).length - kept.length;
    if (kept.length) rules.set(selector, [...(rules.get(selector) ?? []), ...kept]);
  }
  if (rules.size === 0) throw new Error('the CSS had no usable rules');
  // :root raises specificity just enough for a rule to win over the base stylesheet.
  const css = [':root:root { ' + Object.entries(vars).map(([k, v]) => k + ': ' + v).join('; ') + ' }']
    .concat([...rules].map(([s, d]) => (s === 'body' ? ':root body' : ':root ' + s) + ' { ' + d.join('; ') + ' }'))
    .concat('main * { max-width: 100%; }', '@media (max-width: 600px) { :root [class*="g-"] { grid-template-columns: 1fr !important; flex-wrap: wrap !important; } }')
    .join('\n');
  return { css, warnings: dropped ? ['The generated CSS had ' + dropped + ' unusable part(s), which were dropped.'] : [] };
}

// ---- Both passes ----

const reason = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Never throws: a page or stylesheet that cannot be generated falls back to the standard design, with a warning. */
export async function designSite(chat: Chat, site: Site, prompt: string): Promise<{ design: Design | null; warnings: string[] }> {
  const warnings: string[] = [];
  const pages: Record<string, string> = {};
  for (const page of site.pages) {
    try {
      const reply = rec(await chat({ system: HTML_SYSTEM, user: plan(site, page), schemaName: 'page_html', schema: htmlSchema }));
      if (typeof reply.html !== 'string' || !/<[a-z]/i.test(reply.html)) throw new Error('the reply had no HTML');
      const cleaned = cleanHtml(reply.html, page);
      pages[page.route] = cleaned.html;
      warnings.push(...cleaned.warnings);
    } catch (e) {
      warnings.push(page.route + ': no generated HTML, so this page has the standard layout (' + reason(e) + ').');
    }
  }
  if (Object.keys(pages).length === 0) return { design: null, warnings };
  const draft: Design = { css: '', pages };
  const table = selectorTable(site.pages.map((page) => renderBody(site, page, '', draft)));
  const selectors = table.map((r) => r.selector);
  try {
    const user = 'SITE: ' + site.title + '\n\nOWNER\'S DESCRIPTION:\n<<<\n' + prompt + '\n>>>\n\nTABLE:\n' + formatTable(table);
    const cleaned = cleanCss(await chat({ system: CSS_SYSTEM, user, schemaName: 'site_css', schema: cssSchema(selectors) }), selectors);
    return { design: { css: cleaned.css, pages }, warnings: [...warnings, ...cleaned.warnings] };
  } catch (e) {
    return { design: null, warnings: [...warnings, 'No generated CSS, so the site has the standard design (' + reason(e) + ').'] };
  }
}
