// Minimal client for OpenAI-compatible chat completions (Ollama, OpenRouter, ...), JSON output only.

import { noLog, timer } from './log.ts';
import type { Log } from './log.ts';

export interface ChatRequest { system: string; user: string; schemaName: string; schema: object }
/** Sends one system+user exchange and resolves the model's reply parsed as JSON. */
export type Chat = (req: ChatRequest) => Promise<unknown>;

export interface LlmConfig { baseUrl: string; apiKey: string; model: string; timeoutMs: number;
  /** Sent as reasoning_effort when set. "none" stops thinking models from spending the token limit before they answer. */
  reasoning?: string }

export class LlmError extends Error {}

export function configFromEnv(env: Record<string, string | undefined>): LlmConfig {
  return {
    baseUrl: (env.LLM_BASE_URL || 'http://localhost:11434/v1').replace(/\/+$/, ''),
    apiKey: env.LLM_API_KEY || '',
    model: env.LLM_MODEL || 'qwen2.5:7b',
    timeoutMs: Number(env.LLM_TIMEOUT_MS) || 600_000,
    reasoning: env.LLM_REASONING || '',
  };
}

/** Tolerates code fences or prose around the object. */
export function parseJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) throw new SyntaxError('no JSON object in the reply');
  return JSON.parse(text.slice(start, end + 1));
}

type Mode = 'schema' | 'json';

async function post(cfg: LlmConfig, req: ChatRequest, mode: Mode): Promise<Response> {
  // Without schema enforcement the model only knows the shape if we tell it.
  const system = mode === 'schema'
    ? req.system
    : req.system + '\n\nReply with a single JSON object that conforms to this JSON Schema:\n' + JSON.stringify(req.schema);
  const body = {
    model: cfg.model,
    temperature: 0,
    ...(cfg.reasoning ? { reasoning_effort: cfg.reasoning } : {}),
    messages: [{ role: 'system', content: system }, { role: 'user', content: req.user }],
    response_format: mode === 'schema'
      ? { type: 'json_schema', json_schema: { name: req.schemaName, strict: true, schema: req.schema } }
      : { type: 'json_object' },
  };
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (cfg.apiKey) headers.authorization = 'Bearer ' + cfg.apiKey;
  try {
    return await fetch(cfg.baseUrl + '/chat/completions', {
      method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(cfg.timeoutMs),
    });
  } catch (e) {
    const err = e as Error;
    if (err.name === 'TimeoutError') throw new LlmError('The LLM did not answer within ' + Math.round(cfg.timeoutMs / 1000) + 's.');
    throw new LlmError('Cannot reach the LLM at ' + cfg.baseUrl + ' (' + err.message + '). Is Ollama running?');
  }
}

interface Completion {
  choices?: { message?: { content?: unknown; reasoning?: unknown; reasoning_content?: unknown }; finish_reason?: unknown }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

export function makeChat(cfg: LlmConfig, log: Log = noLog): Chat {
  // Remembered once a provider rejects json_schema, so later calls skip the failed attempt.
  let mode: Mode = 'schema';
  const attemptPost = async (req: ChatRequest): Promise<Response> => {
    const elapsed = timer();
    log('llm ' + req.schemaName + ': waiting for ' + cfg.model + ' (' + mode + ' mode)');
    try {
      return await post(cfg, req, mode);
    } catch (e) {
      log('llm ' + req.schemaName + ': failed after ' + elapsed() + ': ' + (e as Error).message);
      throw e;
    }
  };
  return async (req) => {
    const tag = 'llm ' + req.schemaName + ': ';
    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      const elapsed = timer();
      let res = await attemptPost(req);
      if (mode === 'schema' && (res.status === 400 || res.status === 422)) {
        log(tag + 'HTTP ' + res.status + ', provider rejected json_schema; switching to json mode');
        mode = 'json';
        res = await attemptPost(req);
      }
      const text = await res.text();
      if (!res.ok) {
        log(tag + 'HTTP ' + res.status + ' after ' + elapsed());
        const hint = res.status === 404 ? ' If this is Ollama, run: ollama pull ' + cfg.model : '';
        throw new LlmError('The LLM returned HTTP ' + res.status + ' for model ' + cfg.model + ': ' + text.slice(0, 300) + hint);
      }
      try {
        const reply = JSON.parse(text) as Completion;
        const choice = reply.choices?.[0];
        const content = choice?.message?.content;
        log(tag + 'replied in ' + elapsed()
          + (reply.usage ? ', ' + (reply.usage.prompt_tokens ?? '?') + ' tokens in, ' + (reply.usage.completion_tokens ?? '?') + ' out' : '')
          + (choice?.finish_reason === 'length' ? ', CUT OFF at the token limit' : ''));
        if (choice?.finish_reason === 'length') {
          // The same request would be cut off again, so this is not retried.
          const thinking = !content && !!(choice.message?.reasoning || choice.message?.reasoning_content);
          throw new LlmError(thinking
            ? 'The LLM reached the token limit while still thinking, before it answered. Set LLM_REASONING=none in .env to turn thinking off.'
            : 'The LLM\'s reply was cut off at the token limit. A larger context length may help.');
        }
        if (typeof content !== 'string') throw new SyntaxError('no message content');
        return parseJson(content);
      } catch (e) {
        if (e instanceof LlmError) throw e;
        lastError = (e as Error).message;
        log(tag + 'invalid JSON (' + lastError + ')' + (attempt === 0 ? ', retrying' : ', giving up'));
      }
    }
    throw new LlmError('The LLM did not return valid JSON (' + lastError + ').');
  };
}
