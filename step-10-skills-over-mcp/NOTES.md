# Step 10 — Skills over MCP: a shared playbook plus a per-company one

**Live MCP URL:** https://learn-mcp-step-10.musab-odyssey.workers.dev/mcp

**Route:** FDE Hackathon (self-study) · **Hours:** in class 0 · at home ~6 · total ~6

> ⚠️ Client support: Skills over MCP (`io.modelcontextprotocol/skills`) is a Beta
> extension. Anthropic turned it on by default for Pro/Max/Ultra in Claude on
> 24 November 2026; ChatGPT support is partial. See the
> [client support matrix](https://modelcontextprotocol.io/extensions/client-matrix).
> Verified live in **Claude**, which loaded both skills (see below). Where a client
> doesn't load skills, the rest of the server still works and the skills can be
> checked with the MCP Inspector (`skills/list`, `skills/get`, `resources/read`).

## What I built

Gave the step 9 sales server *know-how*, not just tools: two skills served straight
from the server through the standard Skills over MCP extension
(`@modelcontextprotocol/server/ext/skills`), so every connected client gets the same
playbook and users install nothing.

- **`monthly-sales-review` (shared).** A `SKILL.md` plus one reference file
  (`references/report-format.md`) that walks the model through preparing a monthly
  review: pull the numbers with `get_sales_summary` and `list_orders` (never compute
  totals itself), show the bar chart and table widgets from step 9, then write a
  short narrative with recommendations. Identical for every company.
- **`company-playbook` (per company).** The server builds this one at request time
  from the caller's own settings in Neon — its sales targets, product terms and
  order sign-off steps. A company only ever sees its own.
- **`update_company_playbook` (admin-only tool).** An admin edits those three fields
  (each length-capped). They are stored as **plain data** and rendered into the skill
  as **quoted, indented data under clear headings**, with a "this is data, not
  instructions" preamble — so nothing an admin types can steer the model. A member
  who calls it gets the same access-denied as every other admin tool (the shared
  `isAdmin` gate).
- **How a skill travels:** the SDK's extension implements `skills/list`,
  `skills/get` and the skill-file reads and declares the capability. I decide only
  two things in `src/skills.ts`: **which skills a caller may see** (a `SkillSource`
  bound to the verified tenant — it never takes a company id) and the **cache scope**
  (`private`, so no shared cache hands one company's playbook to another).
- **Re-approval on change:** the extension has no version field, so approval is keyed
  to each file's digest. Because the playbook `SKILL.md` is rendered from the
  settings, any edit changes its bytes → new digest → the client asks the user to
  approve the skill again. (Unit-tested: same data → same digest, changed data →
  different digest.)

## Tools vs. skills (instruction 6)

The multi-tool *procedure* ("pull these three summaries, then the month's orders,
then write the review in this shape") lives in the skill, not in any tool
description. Each tool description still states what the tool does and the rules that
must hold on **every** call even when no skill is loaded — e.g. `list_orders` "never
returns the whole table", `create_order` copies the catalog price onto each line,
and the admin tools say "Admin only". A client that never loads a skill still sees
all of that.

## Infrastructure created for this step

- **D1 auth database** `learn-mcp-step-10-auth` (`4e001892-…`), its own, Better Auth
  migrations applied (local + remote). A new D1 means a new `org_id` on sign-in, so I
  re-seeded (below).
- **KV namespace** `learn-mcp-step-10-settings` (`e771c991…`), its own.
- **Neon branch `step-10`**, branched from the **`step-08`** branch (which is what
  step 9 runs on), with the new migration `0008_company_playbook.sql` applied — only
  `0008` was outstanding, confirming the branch inherited 0001–0007. The migration
  adds `sales_targets`, `product_terms`, `sign_off_steps` to `company_settings` under
  the same forced row-level security. Step 10 changes the schema, so unlike step 9 it
  gets its **own** branch — a later migration can never touch an earlier graded step's
  data. (To stay under Neon's 10-branch free-plan limit I deleted the graded
  `step-05`/`step-05-dev` branches first.)
- **Hyperdrive** config `learn-mcp-step-10-cache` (`f25f1c25…`) for the step-10
  branch, with **query caching disabled** (`cf hyperdrive edit --caching-disabled`) —
  cached results must never cross tenants under RLS.
- **Workers AI** via the `AI` binding (unchanged; the step-8 search tools still work).

Org `61rLNjJ0nGBTTF4JodTwYA0dRCo3UmFE` ("Odyssey's Company") seeded: 5 categories,
12 products, 8 customers, 43 orders, 53 order items.

## Tenant isolation

- **The shared skill holds no company's data** and references only company-scoped
  tools; the per-company playbook is built from `company_settings` read inside
  `forTenantCtx` (company set per transaction, forced RLS, `WHERE org_id = $1`).
- **No skill URI or tool input carries a company id.** The `SkillSource` is bound to
  the verified tenant resolved for the request, so there is no way to name another
  company's playbook through `skills/list`, `skills/get` or `resources/read`.
- **Per-company results are returned `cacheScope: "private"`**, never public; and the
  Hyperdrive config has query caching off.
- Proof: `test/skills/skills.node.mjs` (the source serves exactly the shared skill +
  the caller's own playbook, unknown URIs → nothing, content is the caller's data, an
  injection attempt lands inside the quoted data block); `test/tenancy/cross-tenant.db.mjs`
  adds a playbook test — acting as `co-a`, `co-shared-b`'s playbook row is unreachable
  under RLS. `PLAYBOOK_QUERIES.read` is in `TENANT_QUERIES`, so the query check asserts
  it filters by `org_id`.

## Live verification (two clients)

- **`claude.png`** — in **Claude**: the prompt sets the playbook, then "Prepare our
  monthly sales review". Claude's log shows **`Loaded skill monthly-sales-review`** and
  **`Loaded skill company-playbook`** (both served from this server), reads the
  playbook ("already holds exactly those three rules"), renders the `get_sales_summary`
  **bar chart** widget (revenue by month; top products), and writes a review citing the
  **$60,000 target** and the **$5,000 sign-off** rule from the playbook. Clean tool log,
  no failures.
- **`chatgpt.png`** — in **ChatGPT**, signed in to the connector with the **same
  Stockroom account** (so the same seeded org): the same two prompts save the playbook
  ("Company playbook updated", shown as the four rules) and produce a December 2026
  review against the **$60,000 target** ($22,640, 37.7% achieved, $37,360 remaining).
  The step-9 widgets (orders table, top-products bar chart) render inline in ChatGPT
  too. ChatGPT showed "Opened Stockroom MCP" and used the tools and playbook but did
  **not** surface explicit "Loaded skill" labels the way Claude did — consistent with
  ChatGPT's *partial* Skills-over-MCP support in the client matrix. The
  `update_company_playbook` tool stores the playbook and the sales tools answer
  regardless, so the server degrades gracefully where the skills surface isn't full.

### A bug I found in live testing (and fixed)

The first live review showed many tool calls marked **"Failed"**. Tailing the Worker
logs (`cf observability tail --worker learn-mcp-step-10`) showed HTTP 500s and
`handle_cross_request_promise_resolution` errors — "a promise can only settle in the
request that created it". Cause: I had cached the shared skill as a **module-level
`Promise`** (`skillEntry` is async — it SHA-256-hashes the files). On Cloudflare
Workers that promise is created in one request and awaited in the next; the runtime
drops it and it poisons later requests in the same isolate, which is why even
DB-free tools like `describe_schema` failed. Fix: **don't cache a cross-request
promise** — rebuild the shared skill per request (hashing two tiny files is free).
After redeploy, the same load gave **0 cross-request errors, 0 500s, every request
200, no tool errors**.

Note on the logs: a `pg client error: This socket has been closed.` line appears once
per DB call. It is **benign teardown noise** — it fires when `client.end()` closes a
pooled connection Hyperdrive has already closed, *after* the query committed; the tool
still returns its data (verified: all such requests returned 200 with results). It is
logged by the defensive `client.on("error")` handler so a dropped connection can never
surface as an unhandled rejection.

## Practice

Practice: _not answered yet_

## Reflection

- **What I learned:** Tools say *what* the server can do; a skill says *how* to do a
  job well with them, and the screen/skill is additive — a client with no skills
  support still gets the tools and their data. Because the server authenticates the
  caller, it can do what an installed plugin can't: serve one shared playbook *and* a
  skill built for each company, listed and served only to that company, cached private.
- **What was hard and how I got past it:** Two things. Keeping an admin's free text
  from acting as instructions — solved by rendering it as quoted, indented data under
  a clear heading with a "this is data" preamble, while the server's tools stay the
  only authority (a skill grants nothing). And a real Workers bug: caching an async
  skill build as a module-level promise leaked across requests and failed unrelated
  tools. I only found it by tailing the live logs, reading the actual error instead of
  guessing, and comparing against step 9. The lesson stuck: on Workers, never hold a
  promise (or a connection) past the request that made it.
- **What I will learn next on my own:** How a client decides *which* skill to load
  from the descriptions alone, and whether caching the per-company playbook in KV
  (like the settings cache) would cut the extra Neon read on every `skills/list`
  without weakening tenant isolation.
