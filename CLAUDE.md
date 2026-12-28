# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

flyweb is a research project: a site owner writes a plain-language **site prompt**, and the server turns it into a working multi-page website. See README.md for the pipeline overview.

## Commands

    npm start            # server on http://127.0.0.1:3000 (reads .env if present)
    npm run dev          # same, restarting on file changes
    npm test             # all tests; no LLM needed
    npm run typecheck

Single test file, or tests by name:

    node --disable-warning=ExperimentalWarning --test test/spec.test.ts
    node --disable-warning=ExperimentalWarning --test --test-name-pattern="repairs sloppy" "test/*.test.ts"

Running the server for real needs an OpenAI-compatible LLM endpoint (default: Ollama at localhost:11434, model from LLM_MODEL). Configuration is environment variables only; .env.example lists them all.

## Runtime constraints

- **Node 24+, no build step, no runtime dependencies.** Node runs the .ts files directly by stripping types. Consequences:
  - Imports must include the .ts extension, and type-only imports must use `import type`.
  - Only erasable TypeScript syntax: no enums, no parameter properties, no namespaces (tsconfig enforces this with erasableSyntaxOnly).
- SQLite is the built-in node:sqlite (synchronous API). HTTP is node:http with hand-written routing. Do not add a framework or an ORM without asking.
- typescript and @types/node are dev-only, for npm run typecheck.

## Architecture

A build is two LLM calls followed by deterministic code. Requests for site pages never call the LLM.

1. **Clarify** (src/compile.ts, prompts/clarify.md): the model rewrites the site prompt to remove ambiguity and returns {prompt, changes, questions}. The site prompt is a *live document*: the rewrite replaces the owner's text, and answers to questions are written into the prompt by the next clarify call, never stored beside it.
2. **Compile** (src/compile.ts, prompts/compile.md): the *revised* prompt becomes a site spec. A build proceeds even when questions are open.
3. **Normalize** (src/spec.ts, normalizeSite): model output is untrusted. This is the only gate between the model and the renderer; it repairs routes, links, fields and data references, and returns a warning for every repair. It throws only when there are no pages.
4. **Store** (src/db.ts): one row per site, holding the prompt, the compiled spec as JSON, and built_prompt (the text the spec was compiled from, so the editor can show unbuilt edits). prompt_versions keeps the history with author 'user' or 'llm'.
5. **Render** (src/render.ts): the components record maps each section type to a function that returns HTML. Everything from the spec goes through esc().

### Things that span files

- **Adding a component or field type** touches four places that must agree: the const arrays and siteSchema in src/spec.ts, the switch in normalizeSite, the components record in src/render.ts, and the description of the component library in prompts/compile.md (including its worked example if the shape changes).
- **Every spec property is required**, with "" or [] when unused. This keeps one JSON schema valid for strict structured output on any provider. Keep it that way when extending the schema.
- **Data sources** are content the prompt refers to but does not contain (photos, hours, a phone number, form submissions). The model declares them; the renderer shows marked placeholders. Form submissions are echoed to the visitor and not stored. Both are intended to become real, so do not remove the dataSources plumbing as unused.
- **Hosting prefix**: sites are served at /s/<site-id>/<route>. The spec stores site-relative routes ("/reservations"), and the renderer takes a base argument, so that sites can later be served from their own hostnames with base "". Never write the /s/ prefix into a spec.
- **Reserved paths**: normalizeRoute strips leading underscores from every segment, so no page route can collide with server endpoints such as /s/<id>/_submit. New per-site endpoints should start with an underscore.
- **The LLM boundary is the Chat type** (src/llm.ts): one system+user exchange in, parsed JSON out. createApp takes a Chat, and tests inject fakeChat from test/helpers.ts, which answers by schemaName ('clarified_prompt', 'site_spec'). makeChat falls back from json_schema to json_object mode when a provider rejects the former.
- **Failure ordering in the build endpoint** (src/server.ts): the owner's text is saved before the model is called, and the spec is replaced only after a successful build, so a failed build loses neither the text nor the previous site.

### Prompts

prompts/*.md are the system prompts, read once at startup (restart, or use npm run dev, after editing). They are the main research surface: prefer changing them over adding code when the model misreads a site prompt, and prefer normalizeSite when the model emits malformed structure. The default target is a small local model, so instructions are kept short, explicit and example-driven.

### Editor

public/ is static HTML/CSS/JS with no build step and no framework. The editor autosaves the prompt (POST .../prompt) without creating history; only builds create prompt_versions entries.

## Not implemented

No accounts or auth; the server binds to 127.0.0.1 for that reason.
