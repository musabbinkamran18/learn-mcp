# Step 06 notes: Production Data Tools on Neon — Hyperdrive, Writes and Row-Level Security

Live server: https://learn-mcp-step-06.musab-odyssey.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 3 · total 3
Defence video: (not a milestone step — step 4 was the last defence)

## What I built and how to run it

The step 5 sales server, made production-ready:

- **Hyperdrive in front of Neon.** The Worker no longer holds a connection string;
  it reaches Neon only through the `HYPERDRIVE` binding, which pools connections so
  many short tool calls don't exhaust Neon (book lesson 19.17). `src/db.ts` opens a
  `pg` client on `env.HYPERDRIVE.connectionString`.
- **A branch per environment.** `step-06` is the production Neon branch; `step-06-dev`
  is for local work.
- **Two database roles.** The **owner** role (in `DATABASE_URL`, used only by the
  migration and seed scripts) owns the tables. The **connector** role,
  `app_connector`, is what the Worker uses: it can read and write business rows but
  **can't change the schema** and has **NOBYPASSRLS**, so it can never skip a policy.
  It is created in migration `0004`, not in the Neon console (a console role joins
  `neon_superuser` and gets `BYPASSRLS`, which would defeat the policies).
- **New tools:** `list_orders` (date/customer/product filters + cursor pagination,
  never the whole table), `get_sales_summary` (totals by month, product or customer,
  reusing the step-5 named queries), and `create_order` (validated, transactional,
  copying the current `list_price` into `unit_price` as the price at the time of sale).
- **Row-level security** forced on every business table (see below).

Run it:

```
cd step-06-neon-production
npm install
npm run migrate          # applies db/migrations/*.sql (incl. 0004 RLS) to the branch in .dev.vars
npm run seed -- <org_id> # copies demo-company data into my company (two-phase, tenant-aware)
npm test                 # 11 Worker tests + 19 DB tests (data matrix, planted bugs, query check)
npm run deploy           # deploy (after the Hyperdrive id and secrets are set)
```

**Local dev caveat.** cf 1.2's typed `cloudflare.config.ts` accepts only `type` and
`id` for a Hyperdrive binding (no `localConnectionString` or `remote`). The Workers
test runner gets a throwaway local string from `vitest.config.ts`; the real database
is exercised in `test/db/*.db.mjs` against PGlite. I test the live tools against the
deployed Worker in Claude and ChatGPT.

## Row-level security, and which check catches which bug

Every business table has `ENABLE` **and** `FORCE ROW LEVEL SECURITY`, with one policy
`FOR ALL` roles: `USING (org_id = current_setting('app.tenant_id', true))` and the same
`WITH CHECK`. `FORCE` makes it apply to the table owner too, so even the seed script
sets the company. `current_setting(..., true)` returns `NULL` when nothing is set, so a
query with no company **fails closed** — it sees no rows and can write none.

`src/db.ts`'s `forTenant(env, orgId, fn)` wraps every tool's queries in a transaction
that runs `set_config('app.tenant_id', $1, true)` from the **verified token** (never
tool input), so a pooled Hyperdrive connection never carries one company's id into the
next request (book lesson 19.9). The tools also keep `WHERE org_id = $1` as a second
guard.

The tests (`test/db/rls.db.mjs`) plant three bugs to show the two kinds of check needed
(book lessons 19.10 and 19.12):

| Bug | What it is | Caught by |
| --- | --- | --- |
| 1 | A policy with `WITH CHECK (true)` | **The data matrix** — a cross-company insert now succeeds, so the "writing another company's row is refused" check fails. |
| 2 | A tool query run outside `forTenant` (no `set_config`) | **The data matrix** — forced RLS fails closed, so the company can't see its **own** data, and the "can see its own data" check fails. |
| 3 | A tool query with **no `org_id`** in its `WHERE` | **Not** the data matrix (RLS still hides the other company, so acting as a company the answer looks right) — only the **query check**, which runs each query as a role that bypasses RLS against a two-company database and sees the totals change. |

So the data matrix proves the policies work, but it **cannot** catch a query that quietly
relies on RLS alone; the query check (and a cheap lexical guard that every shipped query
mentions `org_id`) covers that gap. Defense in depth: both the database (RLS) and the
code (the `org_id` filter) have to be wrong for a leak, and the query that only relies on
one is still flagged.

## Tenant isolation (how I checked it)

Every business row carries `org_id`; the policies filter by the company set per
transaction from the token; no tool takes an org or user id as input. The connector role
is `NOBYPASSRLS` (a test reads `rolbypassrls` and fails if it is ever true) and can't
change the schema or `TRUNCATE`. The data matrix acts as one company against every table
and tool and finds nothing of the other company's; a second company (`other-co`) is
seeded so the cross-tenant tests are real.

## Practice

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** Row-level security finally made sense when I planted the bugs
  myself and watched which test caught which one. The big idea: the data matrix proves
  the policies isolate companies, but it can't catch a query that forgot its `org_id`
  filter, because RLS quietly hides the other company anyway — so I also need a check
  that runs the queries where RLS can't help. I also learned why the company must be set
  per transaction (a pooled connection would otherwise carry the last company over) and
  why the connector role must be `NOBYPASSRLS` and schema-locked.
- **What was hard, and how I got past it:** Hyperdrive and the cf CLI fought me. cf 1.2's
  typed config wouldn't accept `localConnectionString` or `remote`, and the Workers test
  runner refused to start until the Hyperdrive binding had a local string — I fixed that
  by passing a throwaway one in `vitest.config.ts` and testing the real database with
  PGlite instead. The seed script also broke once RLS was forced (one `INSERT ... SELECT`
  can't read one company and write another), so I split it into two tenant-scoped phases.
- **What I will learn next on my own:** multi-tenant architecture (step 7) — dedicated
  databases for enterprise tenants behind a tenant router, and keeping the cross-tenant
  tests green as the isolation model gets more complex.
