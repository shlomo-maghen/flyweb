import type { Chat } from '../src/llm.ts';

export const RESTAURANT_PROMPT = 'home page: slideshow of my pics. under that list my hours and phone number. at the top of the page show a link to a reservation form. the contact form should ask for name, number, party size, and show a date picker';
export const REVISED_PROMPT = RESTAURANT_PROMPT.replace('the contact form', 'the reservation form is on its own page. it');

const s = (type: string, extra: object = {}) => ({ type, text: '', links: [], data: '', fields: [], submitLabel: '', ...extra });
const f = (name: string, label: string, type: string) => ({ name, label, type, required: true, options: [] });

/** What a well-behaved model would return for the restaurant prompt. */
export const restaurantSpec = () => ({
  title: 'Restaurant',
  dataSources: [
    { id: 'photos', kind: 'images', description: 'Photos of the restaurant' },
    { id: 'hours', kind: 'hours', description: 'Opening hours' },
    { id: 'phone', kind: 'phone', description: 'Phone number' },
    { id: 'reservations', kind: 'submissions', description: 'Reservation requests' },
  ],
  pages: [
    { route: '/', title: 'Home', sections: [
      s('links', { links: [{ label: 'Reserve a table', href: '/reservations' }] }),
      s('slideshow', { data: 'photos' }),
      s('info', { text: 'Hours', data: 'hours' }),
      s('info', { text: 'Phone', data: 'phone' }),
    ] },
    { route: '/reservations', title: 'Reservations', sections: [
      s('form', { text: 'Reservations', data: 'reservations', submitLabel: 'Reserve', fields: [
        f('name', 'Name', 'text'), f('number', 'Phone number', 'tel'), f('party_size', 'Party size', 'number'), f('date', 'Date', 'date'),
      ] }),
    ] },
  ],
});

/** A stand-in for the model that answers each of the two calls by schema name and records what it was sent. */
export function fakeChat(overrides: Record<string, unknown> = {}) {
  const calls: { schemaName: string; user: string }[] = [];
  const replies: Record<string, unknown> = {
    clarified_prompt: {
      prompt: REVISED_PROMPT,
      changes: ['Called the form "reservation form" throughout; "contact form" referred to the same form.'],
      questions: [{ question: 'Should the reservation form also ask for a time?', options: ['Yes', 'No'] }],
    },
    site_spec: restaurantSpec(),
    ...overrides,
  };
  const chat: Chat = async (req) => {
    calls.push({ schemaName: req.schemaName, user: req.user });
    return replies[req.schemaName];
  };
  return { chat, calls };
}
