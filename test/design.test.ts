import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanCss, cleanHtml, designSite, selectorTable } from '../src/design.ts';
import { LlmError } from '../src/llm.ts';
import type { Chat, ChatRequest } from '../src/llm.ts';
import { renderPage } from '../src/render.ts';
import type { Site } from '../src/spec.ts';
import { restaurantSpec } from './helpers.ts';

const site = restaurantSpec() as Site;
const [home, reservations] = site.pages;
const GOOD_HOME = "<section class='hero'><h1>Restaurant</h1><a class='cta' href='/reservations'>Reserve a table</a></section><div class='photos'>{{slideshow-1}}</div><div class='facts'><div class='card'>{{info-2}}</div><div class='card'>{{info-3}}</div></div>";
const PALETTE = { bg: '#101010', fg: '#111111', muted: '#999999', line: '#333', accent: '#ffcc00', accentFg: '#ffffff' };

test('clean HTML keeps its structure, with prefixed classes', () => {
  const { html, warnings } = cleanHtml(GOOD_HOME, home);
  assert.deepEqual(warnings, []);
  assert.equal(html, GOOD_HOME.replaceAll("'", '"').replace(/class="/g, 'class="g-'));
});

test('unsafe or broken HTML is rebuilt', () => {
  const { html, warnings } = cleanHtml('<script>alert(1)</script><style>*{}</style><!-- x --><div onclick="alert(1)" style="color:red" class="a <b hero"><em "broken onclick=x><img src=x onerror=alert(1)>'
    + '<a href="javascript:alert(1)">bad</a><a href="https://evil.example">out</a><p>5 < 6 & {{slideshow-1}} {{slideshow-1}} {{form-9}}</b></section><iframe src="x">z</iframe><h1 title="</h1><script>">t', home);
  assert.doesNotMatch(html, /<script|<style|<img|<iframe|onclick|onerror|style=|javascript:|evil|title=/);
  assert.equal(html.split('{{slideshow-1}}').length, 2, 'a repeated marker is used once');
  assert.ok(html.includes('5 &lt; 6 &amp; </p>{{slideshow-1}}'), 'a component never sits inside a paragraph');
  assert.ok(!html.includes('form-9'));
  assert.equal((html.match(/<(?!\/)(?!br|hr)[a-z]/g) ?? []).length, (html.match(/<\//g) ?? []).length, 'tags are balanced');
  // Left out by the model, so added: the link and both info sections.
  assert.match(html, /<a href="\/reservations">Reserve a table<\/a>/);
  assert.ok(html.includes('{{info-2}}') && html.includes('{{info-3}}'));
  assert.equal(warnings.length, 3);
});

test('the selector table lists each element once, with states and without slideshow internals', () => {
  const rows = selectorTable(['<section class="g-hero"><h1>Hi</h1><p>a</p><p>b</p><a class="g-cta" href="/x">Go</a></section><section class="slideshow"><div class="slides"></div><button class="prev">x</button></section><footer><p>end</p></footer>']);
  assert.deepEqual(rows.map((r) => [r.selector, r.count, r.inside, r.text]).slice(4), [
    ['.g-hero', 1, 'main', ''], ['.g-hero h1', 1, '.g-hero', 'Hi'], ['.g-hero p', 2, '.g-hero', 'a'], ['.g-cta', 1, '.g-hero', 'Go'], ['.g-cta:hover', 1, '.g-hero', ''],
    ['.slideshow', 1, 'main', ''], ['main footer', 1, 'main', ''], ['main p', 1, 'main', 'end'],
  ]);
});

test('CSS is limited to known selectors and harmless declarations, and stays readable', () => {
  const { css, warnings } = cleanCss({ palette: PALETTE, rules: [
    { selector: '.g-hero', css: 'padding: 2rem; position: fixed; background: url(http://evil.example/x); display: none; color: red} body{display:none; font-family: "Unclosed; margin: -5rem; gap: 1rem !important' },
    { selector: '.unknown', css: 'color: red' },
    { selector: '.g-hero', css: 'grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); font-size: 0' },
  ] }, ['.g-hero']);
  assert.match(css, /:root \.g-hero \{ padding: 2rem; gap: 1rem; grid-template-columns: repeat\(auto-fit, minmax\(12rem, 1fr\)\) \}/);
  assert.doesNotMatch(css, /evil|fixed|none|unknown|Unclosed/);
  assert.match(css, /--fg: #ffffff/, 'unreadable text on a dark background is corrected');
  assert.match(css, /--accent-fg: #1a1a1a/);
  assert.match(css, /color-scheme: dark/);
  assert.equal(warnings.length, 1);
  assert.throws(() => cleanCss({ rules: [] }, []), /no usable rules/);
});

test('designSite makes one HTML call per page, then one CSS call that sees the table and not the pages', async () => {
  const calls: ChatRequest[] = [];
  const chat: Chat = async (req) => {
    calls.push(req);
    if (req.schemaName === 'site_css') return { palette: PALETTE, rules: [{ selector: '.g-hero', css: 'padding: 3rem' }] };
    return { html: req.user.includes('PAGE: / ') ? GOOD_HOME : "<div class='panel'>{{form-0}}</div>" };
  };
  const { design, warnings } = await designSite(chat, site, 'dark and moody');
  assert.deepEqual(warnings, []);
  assert.deepEqual(calls.map((c) => c.schemaName), ['page_html', 'page_html', 'site_css']);
  assert.match(calls[2].user, /dark and moody/);
  assert.match(calls[2].user, /^\.g-cta \| 1 \| \.g-hero \| Reserve a table$/m);
  assert.match(calls[2].user, /^\.field label \| 4 /m);
  assert.doesNotMatch(calls[2].user, /<section|data:image/);

  const page = renderPage(site, home, '/s/x', design);
  assert.match(page, /<a class="g-cta" href="\/s\/x\/reservations">/);
  assert.match(page, /data-slideshow/);
  assert.match(page, /padding: 3rem/);
  assert.doesNotMatch(page, /\{\{/);
  const form = renderPage(site, reservations, '/s/x', design);
  assert.match(form, /<h1>Reservations<\/h1>/);
  assert.match(form, /name="party_size"/);
});

test('a failed pass falls back to the standard design', async () => {
  const onlyHome: Chat = async (req) => {
    if (req.schemaName === 'site_css') return { palette: PALETTE, rules: [{ selector: 'main', css: 'gap: 2rem' }] };
    if (req.user.includes('PAGE: / ')) return { html: GOOD_HOME };
    throw new LlmError('cut off');
  };
  const partial = await designSite(onlyHome, site, 'x');
  assert.deepEqual(Object.keys(partial.design!.pages), ['/']);
  assert.match(partial.warnings.join(), /\/reservations: no generated HTML.*cut off/);
  assert.match(renderPage(site, reservations, '', partial.design), /name="party_size"/);

  const none = await designSite(async () => { throw new LlmError('down'); }, site, 'x');
  assert.equal(none.design, null);
  const noCss = await designSite(async (req) => (req.schemaName === 'site_css' ? {} : { html: GOOD_HOME }), site, 'x');
  assert.equal(noCss.design, null);
});
