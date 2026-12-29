# Step 07 — Multi-tenant MCP server and databases

**Live MCP URL:** https://learn-mcp-step-07.musab-odyssey.workers.dev/mcp

**Route:** FDE Hackathon (self-study) · **Hours:** in class 0 · at home ~5 · total ~5

## What I built

Made the step 6 sales server multi-tenant by design:

- **`TENANCY.md`** — a decision record comparing the three isolation models (shared
  tables + RLS, schema per tenant, database per tenant) and the choice: **shared +
  RLS for most companies, a dedicated Neon database for an enterprise tier**. The
  "reason I can write down" for the enterprise retailer is a contractual compliance
  requirement.
- **`src/tenant.ts`** — the one place that resolves `{ orgId, userId, role, tier,
  hyperdriveBinding }` once per request from the verified token. Membership and role
  are re-read from D1 on every request, so a removed member or a demoted admin loses
  access on the next call. Helpers: `tenantKey()` (KV), `tenantObjectName()` (Durable
  Objects), `TenantEnvelope` (background work), `isAdmin()`.
- **Tenant router** (`forTenantCtx` in `src/db.ts`) — turns the tenant context into
  the right database connection. Shared companies use the shared Hyperdrive config
  with the company set per transaction (RLS); an enterprise company uses its own
  Hyperdrive config. **No tool knows which tier it is on.** The tier + binding come
  from a D1 `tenant` registry (migration `0002`), looked up before any Neon hop.
- **Company tools** — `list_my_companies` (reconnect to switch; no switch tool),
  `get_company_settings`, admin-only `update_company_settings` (Neon under RLS,
  cached in KV under `org:<orgId>:settings`, cache cleared on update), admin-only
  `invite_member` and `remove_member` (by email; no tool takes a company or user id).
- **`scripts/migrate-all.mjs`** — applies the numbered migrations to every tenant
  database (shared + each dedicated), so none drifts.
- **`db/migrations/0005_company_settings.sql`** — the settings table, under the same
  forced row-level security as every other business table.
- **`test/tenancy/`** — the cross-tenant suite (below).

## Infrastructure created for this step

- **D1 auth database** `learn-mcp-step-07-auth` (its own, separate from earlier steps).
- **Neon branch** `step-07` with the `app_connector` role (NOBYPASSRLS) and all
  migrations applied.
- **Hyperdrive** `learn-mcp-step-07`, query **caching disabled**.
- **KV namespace** `learn-mcp-step-07-settings` for the per-company settings cache.
- The enterprise tier's dedicated database is **proven by tests**; provisioning a real
  second Neon database + its own Hyperdrive is noted as future work (shared tier is
  live).

## Tenant isolation

- The company comes **only** from the verified token; **no tool, resource or prompt
  takes a company or user id as input** (a source-scan test enforces this).
- Every business query runs through `forTenantCtx`, which sets the company per
  transaction; forced row-level security is the database-level guard; each tool's
  `WHERE org_id = $1` is a second guard.
- KV keys, Durable Object names and background envelopes all start with the company.
- The `app_connector` role is `NOBYPASSRLS`, so it can never skip a policy.

### Cross-tenant suite — every attempt fails (`npm test`: 50 passing)

| Attempt by company A | Result |
| --- | --- |
| Guess company B's order id | Only ever returns A's own row — never B's (RLS) |
| Query with `WHERE org_id` removed | Only A's rows — forced RLS still fences it |
| Insert a row tagged as company B | Refused by `WITH CHECK` |
| Query with no company set | Fails closed — zero rows |
| Reach the enterprise company from the shared connection | Zero rows — different database |
| Read A's cached settings under B's KV key | Keys never collide |
| Resolve a company the user doesn't belong to | Impossible — company from membership, not input |
| Call after being removed | Denied — membership re-checked each request |

## Live verification (two companies, two clients)

- **`claude.png`** — Company A (my first email) in Claude: lists its 43 seeded orders,
  reads its settings, lists its companies.
- **`chatgpt.png`** — the same tools working in ChatGPT (custom MCP server).
- **`claude-company-b.png`** — Company B (a second email, signed up in an incognito
  window): sees **no orders**, reads **USD defaults**, and **order 1043 is not found**
  even though it exists in Company A. This is the isolation proof: a different company
  sees only its own data and a cross-company lookup is refused.

A note from testing: ChatGPT would sometimes "select" the connector in a chat without
exposing its tools (its own session quirk), and the very first database request after
a deploy or a new company could return a one-off "Bad Gateway" because the Hyperdrive
connection was cold — the retry always succeeded. Neither is a server bug.

## Practice

Practice: 1 C, 2 B, 3 D, 4 C, 5 D, 6 D, 7 D, 8 B, 9 C, 10 B, 11 D, 12 C, 13 B, 14 A, 15 A

## Reflection

- **What I learned:** Multi-tenancy is an architecture, not a column. Once the tenant
  is resolved in one module and routed in one place, every tool stays the same whether
  a company is shared-tier or on its own database — and KV keys, object names and
  background work all carry the company for free. The company must come from the
  verified token, never from a tool argument, or the model could be talked into
  crossing companies.
- **What was hard and how I got past it:** Two things. First, the tenant registry
  can't live in a per-tenant business database (you'd need the database to know which
  database to use), so I put it in D1 beside the auth data and resolve it before any
  Neon connection. Second, proving isolation live was fiddly — the browser kept
  reusing my Company A session, so re-authorizing never showed the sign-up page. An
  incognito window (no Stockroom cookie) forced a fresh sign-in and let me create
  Company B. The cross-tenant "guessed id" test also taught me a subtlety: order ids
  are per-company, so I had to assert "no returned row belongs to company B" rather
  than "zero rows."
- **What I will learn next on my own:** How to provision a real dedicated Neon database
  with its own Hyperdrive and run the enterprise tier end to end, and how Durable
  Objects (step 11) will reuse `tenantObjectName` for per-user state like draft orders
  and rate limits.
