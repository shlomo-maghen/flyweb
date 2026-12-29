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

A build is one LLM call (compile) followed by deterministic code. With the "Generated design" option it also makes one HTML call per page and one CSS call. The clarify step exists but is switched off in the editor (CLARIFY in public/editor.js), so Build uses the prompt as written. Requests for site pages never call the LLM.

1. **Clarify** (src/compile.ts, prompts/clarify.md): the model rewrites the site prompt to remove ambiguity and returns {prompt, changes, questions}. **The app never edits the owner's text without approval**: the rewrite is stored as a proposal (POST .../clarify) and replaces the text only when the owner approves it. Answers to questions are written into the proposal by the next clarify call, never stored beside it.
2. **Compile** (src/compile.ts, prompts/compile.md): POST .../build compiles exactly the text it is sent, either the approved proposal or the owner's own version. Open questions do not block it.
3. **Normalize** (src/spec.ts, normalizeSite): model output is untrusted. This is the only gate between the model and the renderer; it repairs routes, links, fields and data references, and returns a warning for every repair. It throws only when there are no pages.
4. **Store** (src/db.ts): one row per site, holding the prompt, the compiled spec as JSON, proposal (the rewrite awaiting approval, ignored once the prompt differs from the text it was based on), and built_prompt (the text the spec was compiled from, so the editor can show unbuilt edits). prompt_versions keeps the history with author 'user' or 'llm' (an approved rewrite).
5. **Generated design**, optional (src/design.ts): prompts/html.md writes the body of each page from its part of the spec, using markers such as {{form-2}} (section type and index) for slideshow, gallery, info and form sections, which the renderer fills in. selectorTable then lists the elements of the rendered pages, and prompts/css.md styles the site from that table without seeing the HTML. A page or stylesheet that fails falls back to the standard design with a warning.
6. **Render** (src/render.ts): the components record maps each section type to a function that returns HTML. Everything from the spec goes through esc(). renderBody uses the generated HTML when the design has some for the page.

### Things that span files

- **Adding a component or field type** touches four places that must agree: the const arrays and siteSchema in src/spec.ts, the switch in normalizeSite, the components record in src/render.ts, and the description of the component library in prompts/compile.md (including its worked example if the shape changes).
- **Every spec property is required**, with "" or [] when unused. This keeps one JSON schema valid for strict structured output on any provider. Keep it that way when extending the schema.
- **Data sources** are content the prompt refers to but does not contain (photos, hours, a phone number, form submissions). The model declares them; the renderer shows marked placeholders. Form submissions are echoed to the visitor and not stored. Both are intended to become real, so do not remove the dataSources plumbing as unused.
- **Generated HTML and CSS are untrusted.** cleanHtml and cleanCss rebuild them from allowlists (tags, attributes, links in the plan, properties, selectors in the table), and SITE_CSP in src/render.ts blocks every script except the slideshow. Extend the allowlists rather than passing model output through. The model's classes get a g- prefix so that they cannot collide with component classes.
- **Hosting prefix**: sites are served at /s/<site-id>/<route>. The spec stores site-relative routes ("/reservations"), and the renderer takes a base argument, so that sites can later be served from their own hostnames with base "". Never write the /s/ prefix into a spec.
- **Reserved paths**: normalizeRoute strips leading underscores from every segment, so no page route can collide with server endpoints such as /s/<id>/_submit. New per-site endpoints should start with an underscore.
- **The LLM boundary is the Chat type** (src/llm.ts): one system+user exchange in, parsed JSON out. createApp takes a Chat, and tests inject fakeChat from test/helpers.ts, which answers by schemaName ('clarified_prompt', 'site_spec', 'page_html', 'site_css'). makeChat falls back from json_schema to json_object mode when a provider rejects the former.
- **Failure ordering in the build endpoint** (src/server.ts): the owner's text is saved before the model is called, and the spec is replaced only after a successful build, so a failed build loses neither the text nor the previous site.

### Prompts

prompts/*.md are the system prompts, read once at startup (restart, or use npm run dev, after editing). They are the main research surface: prefer changing them over adding code when the model misreads a site prompt, and prefer normalizeSite when the model emits malformed structure. The default target is a small local model, so instructions are kept short, explicit and example-driven.

### Editor

public/ is static HTML/CSS/JS with no build step and no framework. The editor autosaves the prompt (POST .../prompt) without creating history; only clarify and build create prompt_versions entries. With CLARIFY on, Build site asks for a proposal first, and builds directly only when the model has no edits and no questions or the owner has already settled on that text. ?_design=standard on a site page shows the standard design of the same build.

## Not implemented

No accounts or auth; the server binds to 127.0.0.1 for that reason.
