# flyweb

Research project: go straight from a plain-language **site prompt** to a working website.

    home page: slideshow of my pics. under that list my hours and phone number.
    at the top of the page show a link to a reservation form. the reservation form
    should ask for name, number, party size, and show a date picker

## Run

Needs Node 24+ and an OpenAI-compatible LLM endpoint. The default is a local [Ollama](https://ollama.com):

    ollama pull qwen2.5:7b
    npm install
    npm start          # http://127.0.0.1:3000

To use another model or OpenRouter, copy .env.example to .env and edit it.

    npm test           # uses a stand-in for the model; no LLM needed
    npm run typecheck

## How it works

1. **Clarify** (prompts/clarify.md). The model edits the site prompt to remove ambiguity and returns
   the revised text, a list of its edits, and questions it could not settle. The site prompt is a live
   document: the revision replaces it, every version is kept, and answers to questions are written
   into the prompt rather than stored beside it.
2. **Compile** (prompts/compile.md). The revised prompt becomes a *site spec*: pages with routes, each
   a list of sections drawn from a fixed component library, plus the *data sources* the prompt refers
   to but does not contain (photos, hours, form submissions).
3. **Normalize** (src/spec.ts). Model output is untrusted. Routes, links, fields and data references
   are validated and repaired, and each repair is reported.
4. **Store** (src/db.ts). Prompt, spec and prompt history live in SQLite, keyed by site id.
5. **Serve** (src/server.ts, src/render.ts). /s/<site-id>/<route> renders the stored spec to HTML.
   No model call happens at request time.

## Not real yet

- Data sources render as marked placeholders. The model already detects them; nothing walks the owner
  through supplying them.
- Form submissions are echoed back to the visitor and not stored.
- No accounts or auth. The server binds to 127.0.0.1.
