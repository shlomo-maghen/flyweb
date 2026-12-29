// Site spec -> HTML. One function per component; everything the spec supplies is escaped.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { Design } from './design.ts';
import type { DataSource, Field, Page, Section, Site } from './spec.ts';

const CSS = readFileSync(new URL('./site.css', import.meta.url), 'utf8');

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c]);

interface Ctx { site: Site; page: Page; base: string; index: number }

const href = (base: string, target: string): string => (target.startsWith('/') ? base + target : target);

const placeholderImage = (label: string, n: number): string => {
  const hue = (n * 67 + 200) % 360;
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 450"><rect width="800" height="450" fill="hsl(' + hue + ',30%,82%)"/>'
    + '<text x="400" y="235" text-anchor="middle" font-family="sans-serif" font-size="34" fill="hsl(' + hue + ',25%,35%)">' + esc(label) + '</text></svg>';
  return 'data:image/svg+xml,' + encodeURIComponent(svg);
};

const images = (source: DataSource | undefined, count: number): string[] =>
  Array.from({ length: count }, (_, i) => {
    const label = 'Photo ' + (i + 1);
    return '<img src="' + placeholderImage(label, i) + '" alt="Placeholder: ' + esc(source?.description || label) + '">';
  });

/** Marks content that stands in for a data source the owner has not set up yet. */
const badge = (source: DataSource | undefined): string =>
  '<span class="badge" title="' + esc(source?.description || 'Not set up yet') + '">placeholder</span>';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

function infoValue(source: DataSource | undefined): string {
  switch (source?.kind) {
    case 'hours':
      return '<table class="hours">' + DAYS.map((d) => '<tr><th scope="row">' + d + '</th><td>9:00 AM – 5:00 PM</td></tr>').join('') + '</table>';
    case 'phone':
      return '<p><a href="tel:+15555550100">(555) 555-0100</a></p>';
    case 'email':
      return '<p><a href="mailto:name@example.com">name@example.com</a></p>';
    case 'address':
      return '<address>123 Example Street<br>Your City</address>';
    default:
      return '<p>' + esc(source?.description || 'Content to be added.') + '</p>';
  }
}

function field(f: Field, id: string): string {
  const attrs = ' id="' + id + '" name="' + esc(f.name) + '"' + (f.required ? ' required' : '');
  const label = '<label for="' + id + '">' + esc(f.label) + (f.required ? ' <span aria-hidden="true">*</span>' : '') + '</label>';
  switch (f.type) {
    case 'textarea':
      return '<div class="field">' + label + '<textarea rows="4"' + attrs + '></textarea></div>';
    case 'select':
      return '<div class="field">' + label + '<select' + attrs + '><option value="">Choose…</option>'
        + f.options.map((o) => '<option>' + esc(o) + '</option>').join('') + '</select></div>';
    case 'checkbox':
      return '<div class="field check"><input type="checkbox" value="yes"' + attrs + '>' + label + '</div>';
    case 'number':
      return '<div class="field">' + label + '<input type="number" min="0" inputmode="numeric"' + attrs + '></div>';
    default:
      return '<div class="field">' + label + '<input type="' + f.type + '"' + attrs + '></div>';
  }
}

const components: Record<Section['type'], (s: Section, ctx: Ctx, source: DataSource | undefined) => string> = {
  heading: (s) => '<h2>' + esc(s.text) + '</h2>',
  text: (s) => s.text.split(/\n\s*\n/).map((p) => '<p>' + esc(p).replace(/\n/g, '<br>') + '</p>').join(''),
  links: (s, ctx) => '<nav class="links">' + s.links.map((l) => '<a class="button" href="' + esc(href(ctx.base, l.href)) + '">' + esc(l.label) + '</a>').join('') + '</nav>',
  slideshow: (s, _ctx, source) => '<section class="slideshow" data-slideshow aria-roledescription="carousel" aria-label="' + esc(s.text || 'Photos') + '">'
    + '<div class="slides" tabindex="0">' + images(source, 4).join('') + '</div>'
    + '<button type="button" class="prev" aria-label="Previous photo">‹</button><button type="button" class="next" aria-label="Next photo">›</button>'
    + badge(source) + '</section>',
  gallery: (s, _ctx, source) => '<section class="gallery" aria-label="' + esc(s.text || 'Photos') + '">' + images(source, 6).join('') + badge(source) + '</section>',
  info: (s, _ctx, source) => '<section class="info">' + (s.text ? '<h2>' + esc(s.text) + ' ' + badge(source) + '</h2>' : badge(source)) + infoValue(source) + '</section>',
  form: (s, ctx) => '<form class="form" method="post" action="' + esc(ctx.base) + '/_submit">'
    + (s.text && s.text !== ctx.page.title ? '<h2>' + esc(s.text) + '</h2>' : '')
    + '<input type="hidden" name="_form" value="' + esc(s.text || ctx.page.title) + '">'
    + s.fields.map((f) => field(f, 's' + ctx.index + '-' + f.name)).join('')
    + '<button type="submit" class="button">' + esc(s.submitLabel) + '</button></form>',
};

const SLIDESHOW_JS = 'for (const el of document.querySelectorAll("[data-slideshow]")) {'
  + 'const track = el.querySelector(".slides"); let paused = false;'
  + 'const go = (d) => { const n = track.children.length, i = Math.round(track.scrollLeft / track.clientWidth); track.scrollTo({ left: ((i + d + n) % n) * track.clientWidth, behavior: "smooth" }); };'
  + 'el.querySelector(".prev").onclick = () => go(-1); el.querySelector(".next").onclick = () => go(1);'
  + 'for (const t of ["pointerenter", "focusin"]) el.addEventListener(t, () => paused = true);'
  + 'for (const t of ["pointerleave", "focusout"]) el.addEventListener(t, () => paused = false);'
  + 'if (!matchMedia("(prefers-reduced-motion: reduce)").matches) setInterval(() => paused || go(1), 5000);'
  + '}';

/** Sent with every site page: the slideshow is the only script that may run, and nothing is loaded from elsewhere. */
export const SITE_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'sha256-"
  + createHash('sha256').update(SLIDESHOW_JS).digest('base64') + "'; form-action 'self'; base-uri 'none'";

function shell(site: Site, base: string, pageTitle: string, body: string, design: Design | null = null, script = ''): string {
  const title = pageTitle && pageTitle !== site.title ? pageTitle + ' – ' + site.title : site.title;
  return '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
    + '<title>' + esc(title) + '</title><style>' + CSS + (design ? '\n' + design.css : '') + '</style></head><body>'
    + '<header class="site"><a href="' + esc(base) + '/">' + esc(site.title) + '</a></header>'
    + '<main>' + body + '</main>' + (script && '<script>' + script + '</script>') + '</body></html>\n';
}

/** The content of a page: the generated HTML when the design has some for it, otherwise the standard components. */
export function renderBody(site: Site, page: Page, base: string, design: Design | null = null): string {
  const sources = new Map(site.dataSources.map((d) => [d.id, d]));
  const section = (s: Section, index: number) => components[s.type](s, { site, page, base, index }, sources.get(s.data));
  const generated = design?.pages[page.route];
  if (generated === undefined) {
    return (page.route === '/' ? '' : '<h1>' + esc(page.title) + '</h1>') + page.sections.map(section).join('\n');
  }
  // cleanHtml escapes quotes in text, so ' href="/' can only be the attribute of a site-relative link.
  return generated.replaceAll(' href="/', () => ' href="' + esc(base) + '/')
    .replace(/\{\{[a-z]+-(\d+)\}\}/g, (_m, i: string) => { const s = page.sections[Number(i)]; return s ? section(s, Number(i)) : ''; });
}

/** base is the URL prefix the site is mounted at ("/s/<id>" today, "" once sites have their own hostnames). */
export function renderPage(site: Site, page: Page, base: string, design: Design | null = null): string {
  const hasSlideshow = page.sections.some((s) => s.type === 'slideshow');
  return shell(site, base, page.route === '/' ? '' : page.title, renderBody(site, page, base, design), design, hasSlideshow ? SLIDESHOW_JS : '');
}

export function renderMessage(site: Site, base: string, title: string, bodyHtml: string, design: Design | null = null): string {
  return shell(site, base, title, '<h1>' + esc(title) + '</h1>' + bodyHtml + '<nav class="links"><a class="button" href="' + esc(base) + '/">Back to home</a></nav>', design);
}

/** Form handling is a placeholder: the entry is shown back to the visitor and not stored. */
export function renderSubmitted(site: Site, base: string, formTitle: string, values: [string, string][], design: Design | null = null): string {
  const rows = values.map(([k, v]) => '<tr><th scope="row">' + esc(k.replace(/_/g, ' ')) + '</th><td>' + esc(v) + '</td></tr>').join('');
  return renderMessage(site, base, 'Thank you', '<p>We received your entry' + (formTitle ? ' for “' + esc(formTitle) + '”' : '') + '.</p>'
    + '<table class="hours">' + rows + '</table><p><span class="badge">placeholder</span> Form entries are not stored or sent anywhere yet.</p>', design);
}
