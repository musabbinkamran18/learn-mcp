# Step 11 — Per-user state with Durable Objects

**Live MCP URL:** https://learn-mcp-step-11.musab-odyssey.workers.dev/mcp

**Route:** FDE Hackathon (self-study) · **Hours:** in class 0 · at home ~6 · total ~6

## What I built

Gave the sales server exact, per-user state that survives between tool calls without
breaking the stateless `/mcp` handler: a **`UserState` Durable Object**, one per
signed-in user, holding a draft order and a rate-limit counter in its own SQLite
storage. Every request for one user's object reaches the same instance, so its reads
and writes are strongly consistent — which KV (can be stale) and Neon (wrong home for
short-lived drafts and counters) can't give.

- **`UserState` (`src/user-state.ts`).** Named `org:<orgId>:user:<userId>` from the
  **verified token**, never tool input — so a user only ever reaches their own object,
  and two users with the same user id in different companies get different objects (the
  org prefix). This is **not** the old `McpAgent`-per-session pattern: the object is
  keyed by the authenticated user, so a draft is the same across chats, reconnects and
  even clients, while the handler stays stateless (`createMcpHandler`).
- **Draft order tools:** `add_to_draft` (set the customer/date, add lines; quantities
  for a product already in the draft are summed), `view_draft` (read-only),
  `clear_draft`, and `submit_draft` — which validates the draft, creates the order in
  Neon through the **same `create_order` logic** (`runCreateOrder`, so there is one
  source of truth, prices copied from the current list price), and **clears the draft
  only after the order is saved** (a failed write keeps the draft so the user can fix it).
- **Per-user rate limit:** at most **20 write actions per user per minute**, counted in
  the object and checked at the start of **every write tool** (the 4 draft tools,
  `create_order`, and the 4 admin writes). Read-only tools are never gated. On the limit
  it returns a clear, recoverable error that says when to retry (book lesson 17.3).
- **Clean-up alarm:** each change (re)sets an alarm for 24h later; when it fires the
  object clears the draft only if it really went untouched that long, otherwise it
  reschedules for the time left. With no requests the object just goes idle (costs
  nothing, keeps its storage) and the alarm still fires on schedule.

## How a same-Worker Durable Object is wired

- **Declared** in `cloudflare.config.ts` as
  `exports: { UserState: exports.durableObject({ storage: "sqlite" }) }`. On first
  deploy cf reconciled it automatically — the deploy log shows
  **`Durable Object exports reconciliation: Created: UserState`**. No separate
  migration command, unlike a D1 or Neon schema change.
- **Reached** through the Worker's **own exports**, not a separate env binding:
  `import { exports as workerExports } from "cloudflare:workers"`, then
  `workerExports.UserState.getByName(tenantObjectName(auth))`. Cloudflare recommends
  this for a same-Worker object (a self-referencing env binding would be circular), and
  it works the same way in the tool handlers and in the tests.

## Infrastructure created for this step

- **D1 auth database** `learn-mcp-step-11-auth` (`5362fb5a-…`), its own, Better Auth +
  tenant migrations applied. A new D1 means a new `org_id` on sign-in, so I re-seeded
  (below).
- **KV namespace** `learn-mcp-step-11-settings` (`7b30c8b1…`), its own.
- **`UserState` Durable Object namespace**, SQLite-backed, created on deploy.
- **No new Neon branch.** Step 11 adds **no Neon migration** — the draft and the
  rate-limit counter live in the Durable Object's SQLite storage, not in Neon — so (like
  step 9 reused step-08's branch) it **reuses step 10's `step-10` branch** and its
  **Hyperdrive** config (`f25f1c25…`, query caching off). `submit_draft` writes to the
  same business tables through that Hyperdrive binding. This also keeps me under Neon's
  10-branch free-plan limit.
- **Workers AI** via the `AI` binding (unchanged).

Org `iNpSzoAiX62rkFRwK4TB8zixdSfhnfiX` ("Odyssey's Company") seeded into the shared
`step-10` branch: 5 categories, 12 products, 8 customers, 43 orders, 53 order items.

## Tenant isolation

- **Every Durable Object is named from the verified company and user ids**
  (`org:<orgId>:user:<userId>`, via step 7's `tenantObjectName`), never from tool input.
  No tool takes a company or user id. Unit-tested: the same user id in two companies
  never shares a draft.
- **The rate-limit counter is per user** (per object), so one user's calls never count
  against another's, and the count is exact — the single-threaded object and its input
  gate serialize the read-modify-write, so two "simultaneous" calls can't both slip past
  (proven by the unit test below).
- `submit_draft` writes to Neon through `forTenantCtx` (company set per transaction,
  forced row-level security, `WHERE org_id = $1`), exactly like `create_order`.
- The cross-tenant suite (`test/tenancy/cross-tenant.db.mjs`) still passes.

## Tests

- `test/user-state/user-state.test.ts` (Workers runtime, miniflare — the real object):
  draft built over several calls (quantities merge), clear, **naming isolation** (same
  user id, two companies → separate objects), the **exact rate limit under 21 truly
  simultaneous calls** (exactly one refused), and the **clean-up alarm** (clears a stale
  draft, keeps a fresh one and reschedules).
- Full suite green: **vitest 24** (incl. 6 new Durable Object tests), **db 36**
  (PGlite), **retrieval 10/10**, **widgets 10**, **skills 9**; `typecheck` clean.

## Live verification (two clients)

- **`claude.png`** — in **Claude**: the draft walkthrough and the rate-limit test in one
  go. The draft built up (customer 2, product 3 × 5, product 7 × 2), `submit_draft`
  recorded **order 1044** (Clifton Cash & Carry, 2 line items, total 1310.00, dated
  30 Dec 2026), and a second `view_draft` showed it **cleared after saving**. The
  rate-limit test then made 22 individual `add_to_draft` calls: calls **1–16 succeeded
  and 17–22 were refused** with *"Rate limit reached: at most 20 write actions per minute
  for this user. Try again in about 17 second(s)."* It tripped at the 21st **write**, not
  the 21st call to this tool: the 3 adds + the submit from the first part already spent 4
  of the 20 in the same minute, and the two read-only `view_draft` calls didn't count —
  exactly the shared per-user write limit working. Claude also showed **"Used the Company
  playbook skill"**, so the step-10 skills are still live on this server.
- **`chatgpt.png`** — in **ChatGPT**, signed in to the connector with the **same account**
  (same user, same Durable Object). "Start a draft for customer 2" set the customer on my
  **existing** draft and returned **`product 4 × 16`**, and ChatGPT flagged *"existing
  draft detected"*. That is the **leftover from Claude's rate-limit test** (the 16 adds of
  product 4 that succeeded before the 17th was refused) showing up in a different client —
  end-to-end proof that the draft is **durable, strongly consistent per-user state that
  crosses sessions and clients**, not per-session state. The draft tools and the connector
  work in ChatGPT; the server degrades to the tools where a client's surface differs.

## Practice

Practice: _not answered yet_

## Reflection

- **What I learned:** where state is allowed in a stateless server. The `/mcp` handler
  keeps nothing in memory, but a draft built over several messages and an exact per-user
  rate limit need to be strongly consistent — so they go in a Durable Object keyed by the
  authenticated user, not KV (can be stale), not Neon (wrong home for short-lived state),
  and not an MCP session. The object is reached through the Worker's own `exports`, so
  there is no circular self-binding, and its single-thread + input gate make a counter
  exact for free.
- **What was hard and how I got past it:** two things. Reaching a same-Worker Durable
  Object — the env-binding route is circular, and I only found the right pattern
  (`import { exports } from "cloudflare:workers"`) by reading the cf config types, which
  also let me test the object in the Worker runtime the same way the tools call it. And
  seeing the rate limit trip at call 17, not 21, in the live test — which turned out to be
  correct: the limit covers all write actions per user per minute, and earlier writes in
  the same minute counted. The ChatGPT draft carrying Claude's leftover 16× product 4 was
  the clearest proof the whole design works.
- **What I will learn next on my own:** when a per-user Durable Object should also hold a
  short-lived cache (and how its alarm interacts with that), and how background work in
  step 12 (Queues) re-checks a user's current membership before it writes, since a draft
  submitted by a user who was removed moments earlier must not go through.
