import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeRoute, normalizeSite } from '../src/spec.ts';
import { restaurantSpec } from './helpers.ts';

test('normalizeRoute cleans routes and never yields a reserved "_" segment', () => {
  assert.equal(normalizeRoute('Reserve a Table/'), '/reserve-a-table');
  assert.equal(normalizeRoute('/'), '/');
  assert.equal(normalizeRoute('/_submit?x=1'), '/submit');
  assert.equal(normalizeRoute('/Menu/Lunch#top'), '/menu/lunch');
});

test('a well-formed spec passes through unchanged and without warnings', () => {
  const { site, warnings } = normalizeSite(restaurantSpec());
  assert.deepEqual(warnings, []);
  assert.deepEqual(site, restaurantSpec());
});

test('repairs sloppy model output', () => {
  const { site, warnings } = normalizeSite({
    title: '',
    dataSources: [{ id: 'Pics', kind: 'text', description: '' }],
    pages: [
      { route: 'Home Page', title: 'Welcome', sections: [
        { type: 'links', links: [{ label: 'Book', href: 'booking' }, { label: 'Menu', href: '/menu' }, { label: 'Map', href: 'https://example.com/map' }, { label: 'Evil', href: 'javascript:alert(1)' }] },
        { type: 'slideshow', data: 'Pics' },
        { type: 'info', text: 'Opening hours' },
        { type: 'marquee', text: 'hi' },
        { type: 'heading' },
      ] },
      { route: '/Booking/', sections: [
        { type: 'form', fields: [{ label: 'Party size', type: 'number' }, { label: 'Party size', type: 'bogus' }, { name: 'when', label: 'When', type: 'select' }] },
      ] },
      { route: '/booking', title: 'dup', sections: [] },
    ],
  });
  const [home, booking] = site.pages;
  assert.equal(site.pages.length, 2);
  assert.equal(home.route, '/', 'first page becomes home when none is "/"');
  assert.equal(site.title, 'Welcome');
  assert.deepEqual(home.sections[0].links, [{ label: 'Book', href: '/booking' }, { label: 'Map', href: 'https://example.com/map' }]);
  assert.deepEqual(home.sections.map((x) => x.type), ['links', 'slideshow', 'info']);
  // The slideshow pointed at a text source, so it gets an images source of its own.
  assert.equal(site.dataSources.find((d) => d.id === home.sections[1].data)?.kind, 'images');
  assert.equal(site.dataSources.find((d) => d.id === home.sections[2].data)?.kind, 'hours');
  assert.deepEqual(booking.sections[0].fields.map((x) => [x.name, x.type]), [['party_size', 'number'], ['party_size_2', 'text'], ['when', 'text']]);
  assert.equal(booking.sections[0].submitLabel, 'Submit');
  assert.equal(site.dataSources.find((d) => d.id === booking.sections[0].data)?.kind, 'submissions');
  assert.ok(warnings.length >= 4, warnings.join(' | '));
});

test('rejects a spec with no pages', () => {
  assert.throws(() => normalizeSite({ title: 'x', pages: [] }), /no pages/);
  assert.throws(() => normalizeSite('nonsense'), /no pages/);
});
