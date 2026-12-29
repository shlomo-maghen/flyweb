# flyweb

Research project: go straight from a plain-language **site prompt** to a working website.

    a website for my japan tour business

    list my services:
    - I book trips for you totally hands off.
    - i build your itinerary
    - i consult with you about your japan trip

    at the top add a link to a contact form. the form should have the title: contact me to find out more. Ask for name, number, and their travel date.

    Theme: bamboo forest, prefer green and brown, dark theme

The site it builds, with the "Generated design" option on:

![Home page with a contact link and the list of services](docs/japan_1.png)

![Contact form asking for name, number and travel date](docs/japan_2.png)

## Run

Needs Node 24+ and an OpenAI-compatible LLM endpoint. The default is a local [Ollama](https://ollama.com):

    ollama pull qwen2.5:7b
    npm install
    npm start          # http://127.0.0.1:3000

To use another model or OpenRouter, copy .env.example to .env and edit it.

    npm test           # uses a stand-in for the model; no LLM needed
    npm run typecheck

## How it works

1. **Clarify** (prompts/clarify.md), switched off in the editor for now. The model proposes a less ambiguous version of the site prompt, with a
   list of its edits and questions it could not settle. The owner's text changes only if they approve
   the proposal; they can also answer the questions for a new proposal, or build their own version as is.
2. **Compile** (prompts/compile.md). The prompt becomes a *site spec*: pages with routes, each
   a list of sections drawn from a fixed component library, plus the *data sources* the prompt refers
   to but does not contain (photos, hours, form submissions).
3. **Normalize** (src/spec.ts). Model output is untrusted. Routes, links, fields and data references
   are validated and repaired, and each repair is reported.
4. **Store** (src/db.ts). Prompt, spec and prompt history live in SQLite, keyed by site id.
5. **Generated design**, optional (src/design.ts, prompts/html.md, prompts/css.md). The model writes the
   HTML of each page, then one stylesheet for the site from a table of the elements on the pages. Both are
   rebuilt from allowlists, and anything unusable falls back to the standard design.
6. **Serve** (src/server.ts, src/render.ts). /s/<site-id>/<route> renders the stored spec to HTML.
   No model call happens at request time.

## Not real yet

- Data sources render as marked placeholders. The model already detects them; nothing walks the owner
  through supplying them.
- Form submissions are echoed back to the visitor and not stored.
- No accounts or auth. The server binds to 127.0.0.1.
