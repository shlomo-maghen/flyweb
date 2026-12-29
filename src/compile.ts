// Site prompt -> (proposed rewrite, open questions) -> owner approves -> site spec.
import { readFileSync } from 'node:fs';
import type { Chat } from './llm.ts';
import { normalizeSite, siteSchema } from './spec.ts';
import type { Site } from './spec.ts';

const promptFile = (name: string) => readFileSync(new URL('../prompts/' + name, import.meta.url), 'utf8');
const CLARIFY_SYSTEM = promptFile('clarify.md');
const COMPILE_SYSTEM = promptFile('compile.md');

export const MAX_PROMPT_CHARS = 20_000;

export interface Question { question: string; options: string[] }
export interface Answer { question: string; answer: string }
export interface Clarified { prompt: string; changes: string[]; questions: Question[] }
/** A rewrite waiting for the owner's approval. basedOn is the owner's text it was made from. */
export interface Proposal extends Clarified { basedOn: string }

const clarifySchema = {
  type: 'object',
  properties: {
    prompt: { type: 'string' },
    changes: { type: 'array', items: { type: 'string' } },
    questions: {
      type: 'array',
      items: {
        type: 'object',
        properties: { question: { type: 'string' }, options: { type: 'array', items: { type: 'string' } } },
        required: ['question', 'options'],
        additionalProperties: false,
      },
    },
  },
  required: ['prompt', 'changes', 'questions'],
  additionalProperties: false,
};

const strings = (v: unknown, max: number): string[] =>
  (Array.isArray(v) ? v : []).filter((x): x is string => typeof x === 'string').map((x) => x.trim().slice(0, max)).filter(Boolean);

/** Asks the model for a less ambiguous version of the prompt, folding in any answers. The result is only a proposal. */
export async function clarify(chat: Chat, prompt: string, answers: Answer[] = []): Promise<Clarified> {
  let user = 'SITE PROMPT:\n<<<\n' + prompt + '\n>>>';
  if (answers.length) {
    user += '\n\nTHE OWNER ANSWERED THESE QUESTIONS. Write the answers into the site prompt:\n'
      + answers.map((a) => 'Q: ' + a.question + '\nA: ' + a.answer).join('\n\n');
  }
  const out = (await chat({ system: CLARIFY_SYSTEM, user, schemaName: 'clarified_prompt', schema: clarifySchema })) as Record<string, unknown> | null;
  const revised = typeof out?.prompt === 'string' ? out.prompt.trim().slice(0, MAX_PROMPT_CHARS) : '';
  // An empty rewrite would destroy the owner's document; keep theirs.
  const next = revised || prompt;
  const edited = next !== prompt.trim();
  let changes = edited ? strings(out?.changes, 500).slice(0, 20) : [];
  if (edited && changes.length === 0) changes = ['The prompt was reworded.'];
  const questions = (Array.isArray(out?.questions) ? out.questions : []).slice(0, 5).flatMap((q: unknown): Question[] => {
    const r = (q ?? {}) as Record<string, unknown>;
    const question = typeof r.question === 'string' ? r.question.trim().slice(0, 500) : '';
    return question ? [{ question, options: strings(r.options, 200).slice(0, 6) }] : [];
  });
  return { prompt: next, changes, questions };
}

export async function compileSite(chat: Chat, prompt: string): Promise<{ site: Site; warnings: string[] }> {
  const raw = await chat({ system: COMPILE_SYSTEM, user: 'SITE PROMPT:\n<<<\n' + prompt + '\n>>>', schemaName: 'site_spec', schema: siteSchema });
  return normalizeSite(raw);
}
