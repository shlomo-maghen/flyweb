// Minimal client for OpenAI-compatible chat completions (Ollama, OpenRouter, ...), JSON output only.

export interface ChatRequest { system: string; user: string; schemaName: string; schema: object }
/** Sends one system+user exchange and resolves the model's reply parsed as JSON. */
export type Chat = (req: ChatRequest) => Promise<unknown>;

export interface LlmConfig { baseUrl: string; apiKey: string; model: string; timeoutMs: number }

export class LlmError extends Error {}

export function configFromEnv(env: Record<string, string | undefined>): LlmConfig {
  return {
    baseUrl: (env.LLM_BASE_URL || 'http://localhost:11434/v1').replace(/\/+$/, ''),
    apiKey: env.LLM_API_KEY || '',
    model: env.LLM_MODEL || 'qwen2.5:7b',
    timeoutMs: Number(env.LLM_TIMEOUT_MS) || 600_000,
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

export function makeChat(cfg: LlmConfig): Chat {
  // Remembered once a provider rejects json_schema, so later calls skip the failed attempt.
  let mode: Mode = 'schema';
  return async (req) => {
    let lastError = '';
    for (let attempt = 0; attempt < 2; attempt++) {
      let res = await post(cfg, req, mode);
      if (mode === 'schema' && (res.status === 400 || res.status === 422)) {
        mode = 'json';
        res = await post(cfg, req, mode);
      }
      const text = await res.text();
      if (!res.ok) {
        const hint = res.status === 404 ? ' If this is Ollama, run: ollama pull ' + cfg.model : '';
        throw new LlmError('The LLM returned HTTP ' + res.status + ' for model ' + cfg.model + ': ' + text.slice(0, 300) + hint);
      }
      try {
        const content = (JSON.parse(text) as { choices?: { message?: { content?: unknown } }[] }).choices?.[0]?.message?.content;
        if (typeof content !== 'string') throw new SyntaxError('no message content');
        return parseJson(content);
      } catch (e) {
        lastError = (e as Error).message;
      }
    }
    throw new LlmError('The LLM did not return valid JSON (' + lastError + ').');
  };
}
