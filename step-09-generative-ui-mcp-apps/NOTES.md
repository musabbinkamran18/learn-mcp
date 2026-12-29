# Step 09 — Generative UI with MCP Apps: widgets that render in the chat

**Live MCP URL:** https://learn-mcp-step-09.musab-odyssey.workers.dev/mcp

**Route:** FDE Hackathon (self-study) · **Hours:** in class 0 · at home ~6 · total ~6

## What I built

Gave the step 8 sales server a face: three React widgets that render inside the
chat in **both Claude and ChatGPT**, built with the standard
`@modelcontextprotocol/ext-apps` APIs only (nothing client-specific), so one
bundle works in both.

- **`OrdersTable`** → linked to `list_orders`. Renders the orders as a table and
  reads the same `structuredContent` the model sees. "Load more" calls
  `list_orders` back through the host (`app.callServerTool`) with the cursor — the
  widget drives a tool, the model isn't involved. Customer and city are rendered as
  text by React (never `innerHTML`), so a name that contains HTML can't run.
- **`SalesChart`** → linked to `get_sales_summary`. A plain **SVG** bar chart (no
  chart library, to keep the bundle small and portable). It picks the label and
  value columns generically, so month/product/customer summaries all chart.
- **`OrderForm`** → linked to a new read-only tool **`prepare_order`**, which
  returns the company's customers and products for the dropdowns. On submit the
  widget calls **`create_order`** back through the host — the classic widget →
  server write path.
- **How a tool gets a screen:** each tool declares `_meta.ui.resourceUri`, and the
  matching `ui://` resource is registered with `RESOURCE_MIME_TYPE`
  (`text/html;profile=mcp-app`). Hosts without the apps surface ignore `_meta.ui`
  and just show the tool's text + `structuredContent`, so it degrades gracefully.
- **Build:** `scripts/build-widgets.mjs` bundles each React widget (React +
  the ext-apps runtime) into one self-contained HTML document with esbuild — no
  CDN fetches, because the iframe CSP blocks them — and writes them into
  `src/widgets/generated.ts` as a `{ uri → html }` map the Worker imports. It runs
  automatically before `build`, `deploy`, `typecheck` and `test`.
- **Theming:** colours and fonts come from the host's own style variables
  (ext-apps' `useHostStyleVariables` / `useDocumentTheme`), so the widget matches
  the surrounding chat in light and dark. Verified live: dark in Claude, light in
  ChatGPT, from the same bundle.

## Infrastructure created for this step

- **D1 auth database** `learn-mcp-step-09-auth` (its own, separate from earlier steps).
- **KV namespace** `learn-mcp-step-09-settings` (its own).
- **Neon branch + Hyperdrive: reused from step 8 on purpose.** Step 9 is UI only and
  adds **no migrations**, so instead of standing up a new branch it shares the
  step-08 Neon branch and Hyperdrive. The one-branch-per-step rule exists to stop a
  later *migration* from breaking an earlier graded step; with no schema change here
  there's nothing to isolate. Because step 9 has its own D1, my sign-in gets a **new
  `org_id`**, so any order the form creates is fenced to that org by row-level
  security and never touches step-08's data. (If a later step needs a migration, it
  gets its own branch, as normal.)
- **Workers AI** via the `AI` binding (unchanged from step 8; the step-8 search
  tools still work on the shared branch).

## Tenant isolation

- Every widget shows **only the signed-in company's data**: the widgets render
  whatever `structuredContent` the tool returns, and every tool still resolves the
  company from the verified token and runs inside `forTenantCtx` (company set per
  transaction, forced row-level security, `WHERE org_id = $1` as a second guard).
- **No tool takes a company or user id as input** — including the new
  `prepare_order`, which reads the customers and products for the signed-in company
  only.
- **The widget is a convenience, not the guard.** When the OrderForm calls
  `create_order` back through the host, the server re-checks the caller's company on
  that request exactly as it would for a typed request — a direct call that skips the
  form is fenced the same way.
- The new `FORM_OPTIONS` queries are in `TENANT_QUERIES`, so the query check in
  `test/db/rls.db.mjs` asserts they filter by `org_id`. `npm test` → all passing.

## Live verification (two clients)

- **`claude.png`** — "Show me my recent orders" in **Claude** (dark): the
  `OrdersTable` widget renders orders #1001–#1020 with Order / Date / Customer /
  City / Lines / Total and a working **Load more** button.
- **`chatgpt.png`** — the **same** prompt in **ChatGPT** (light): the same widget
  renders inline, its theme following ChatGPT instead of Claude. One bundle, both
  clients — the portability goal of this step.

A note from testing: the very first tool call right after adding the connector (or
after a deploy) can fail once with a "not connected" or "Bad Gateway" message while
the Hyperdrive connection is cold; sending the prompt again always works. Not a
server bug.

## Practice

Practice: 1 B, 2 C, 3 B, 4 B, 5 C, 6 C, 7 B, 8 B, 9 A, 10 D, 11 D, 12 C, 13 B, 14 C, 15 A

## Reflection

- **What I learned:** A widget is just another face on the same tool — the tool
  still returns its text and `structuredContent`, and the screen is additive. The
  thing that clicked was the split: the tool declares `_meta.ui.resourceUri` and
  returns data, while a separate `ui://` resource serves the HTML, and the host
  wires them together and renders the page in a sandboxed iframe. Because the data
  is already there, the same server works in a host with no screens at all. I also
  learned why untrusted text has to be rendered as text (React escaping), not HTML,
  and that a button on the page calls the server directly — so the server, not the
  widget, has to be the real guard.
- **What was hard and how I got past it:** The build. The widgets are React and run
  in the browser, but the Worker runs in a different runtime with no DOM, so I
  couldn't just add them to the Worker's TypeScript project. I split it: esbuild
  bundles each widget (React + ext-apps inlined, no CDN because the iframe CSP
  blocks it) into one self-contained HTML file, a generated module hands those
  strings to the Worker, and a separate `tsconfig.widgets.json` type-checks the
  browser code. I kept the pure data logic (which column is the chart's value, the
  four loading/empty/error/full states) in a plain `.ts` file so I could unit test
  it in Node without a DOM, and added a check that every tool's `ui://` actually has
  a built resource — the exact thing that makes a widget silently not appear.
- **What I will learn next on my own:** How the model decides *which* widget to show
  from the tool descriptions alone, and where this sits in the three ways to make a
  screen (fixed, approved parts, open) — step 19 builds the generative dashboard
  that composes a screen from approved parts, and I want to understand the jump from
  "one fixed screen per tool" to that.
