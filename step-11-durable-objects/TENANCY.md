# Stockroom tenancy decision record

How one deployment of the Stockroom sales server keeps many companies' data apart,
which isolation model each kind of customer gets, and where every piece of the
server picks up the tenant. This is the architecture the rest of step 7 builds to.

> **Stockroom's situation.** Stockroom is signing many small distributors on a
> shared plan and one large retailer that, for compliance, insists on its own
> database and its own sign-in. One deployment must serve them all, and a single
> leak between them would end the business.

## The three ways to keep tenant data apart

A *tenant* is a customer company. There are three standard ways to keep tenants'
data apart in Postgres. The comparison below is drawn from the book,
[19.7 Shared tables, or a database per company?](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/three-ways-to-keep-data-apart/),
and [Neon: multitenancy](https://neon.com/docs/guides/multitenancy).

| | **Shared tables + RLS** (pool) | **Schema per tenant** (bridge) | **Database/project per tenant** (silo) |
| --- | --- | --- | --- |
| **What it is** | One set of tables; every row carries `org_id`; row-level security enforces separation per transaction | One named set of tables (a Postgres schema) per company, in one database | A separate database (a separate Neon project) per company, with its own compute |
| **Isolation** | Good, but one wrong `WHERE` or a role with `BYPASSRLS` can leak; the guard is RLS + the connector role | Moderate; separation is the schema boundary | Strongest; nothing is shared, so a bug in one company's query cannot read another's rows |
| **Cost** | Lowest; one database for everyone | Mid; still one database instance | Higher per company, but Neon projects scale to zero, so an idle project is "virtually free" |
| **Migrations** | One run changes every company | Runs once **per schema** — 800 schemas means 800 runs | Runs once **per database** — must reach every project by script |
| **Noisy neighbour** | High: one company's heavy query slows all | Moderate: shared compute | Eliminated: a spike in one project doesn't touch others |
| **Backups / PITR** | One backup covers all; restoring one company is hard | Schema-level restore is possible but awkward at scale | Per-company point-in-time recovery, with no risk to the fleet |
| **Compliance / residency** | Hard: all customers share tables and a region | Limited regional isolation | Easiest: a company's data can live in its own region |
| **Scale ceiling** | Scales to many companies | Thousands of schemas strain Postgres' catalog | Scales horizontally across projects |

Two reputable sources point slightly different ways. Neon, optimising for its own
scale-to-zero projects, "recommend[s] the project-per-user route if possible." The
book takes the opposite default for most products: **"Start every company in shared
tables. Move one to its own schema or database for a reason you can write down."**
We follow the book, because Stockroom has hundreds of small distributors for whom a
project each would multiply migrations and operational cost for no benefit — and it
gives us exactly one company with a reason we *can* write down.

## Stockroom's decision

**Shared tables with row-level security for most companies, and a dedicated Neon
database for an "enterprise" tier.** Schema-per-tenant is rejected: it sits between
the two with the downsides of both (per-schema migrations, a growing catalog) and no
advantage for us.

- **Shared tier (the default).** Every small distributor is a row-level tenant in
  the shared `step-07` database. Each business row carries `org_id`; row-level
  security is **forced** on every business table (step 6, migration `0004`); the
  company is set for one transaction with `set_config('app.tenant_id', $1, true)`
  through the `forTenant` helper; the Worker connects as `app_connector`, a role
  created `NOBYPASSRLS` so it can never skip a policy.
- **Enterprise tier (by documented reason).** The large retailer's contract
  requires its data in a separate database. It gets its own Neon database behind its
  own Hyperdrive config, with the **same** numbered migrations applied. This is the
  book's "move one out for a reason you can write down": the reason is a contractual
  compliance requirement, recorded here.

**The reason we can write down (the enterprise retailer):** contractual data
isolation / residency for compliance. No performance reason and no distributor
qualifies today; if a distributor later shows a noisy-neighbour problem, the first
fix is per-company limits (step 20), not a dedicated database.

### How the decision is hidden from the tools

The isolation model is a property of the tenant, not of any tool. A **tenant router**
(step 7, instruction 4) is the one place that turns a tenant context into the right
database client: a shared-tier company gets a scoped transaction on the shared
Hyperdrive config; an enterprise company gets a transaction on its own Hyperdrive
config. **No tool code knows which tier it is using** — it just asks the router for a
client and runs its fixed SQL. One router means one place to get right and to test
([19.11](https://agentfactory.panaversity.org/building-ai-workers/business-data-and-retrieval/each-companys-own-rules-and-data/)).

## Where the tenant comes from

The company comes **only from the verified token**, chosen by the user when they
connect ([18.10](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/where-the-tenant-comes-from/)).
There is no `switch_company` tool and **no tool, resource or prompt takes a company
or user ID as input**. A user who belongs to two companies reconnects to switch.

On **every request**, the tenant module re-checks against the D1 membership table
that the user is still a member of that company and reads their current role, so a
removed member or a demoted admin loses access on their *next* call rather than when
the token expires ([18.14](https://agentfactory.panaversity.org/building-ai-workers/securing-connectors/a-companys-life/)).
Membership decides *which* company's data a call may touch; role decides *what* the
call may do there.

## Where the server touches company data, and how each gets the tenant

Every place below must carry the company. The tenant module (instruction 3) resolves
`{ orgId, userId, role, tier }` once per request and hands it to each.

| Place | Today (step 6) | Step 7 target |
| --- | --- | --- |
| **`describe_schema`** (read) | static schema text, no data | no tenant needed; stays static |
| **`answer_business_question`** (read) | `forTenant(env, auth.orgId, …)`, fixed SQL bound to `org_id` | via tenant router, scoped transaction |
| **`compare_designs`** (read) | `forTenant`, reads shared staging + tenant rows | via tenant router |
| **`list_orders`** (read) | `forTenant`, `WHERE org_id = $1` + RLS | via tenant router |
| **`get_sales_summary`** (read) | `forTenant`, grouped query bound to `org_id` | via tenant router |
| **`create_order`** (write) | `forTenant` transaction, every insert carries `org_id`, RLS `WITH CHECK` | via tenant router; re-check role before write |
| **`list_company_members`** (read, admin) | D1 `member` table filtered by `organizationId`, inline `role !== "admin"` check | role check moves to the tenant context, not inline |
| **Company settings** | — (none yet) | new `get_/update_company_settings`, stored in Neon with RLS, cached in **Workers KV** under `tenantKey(ctx, "settings")`, cache cleared on update |
| **Members / invites** | — | `invite_member` / `remove_member` (admin only) via Better Auth's organization plugin, inside the tenant context |
| **KV keys** | — | every key built with `tenantKey(ctx, …)` → `org:<orgId>:…` so two companies can never share an entry |
| **Durable Object names** (step 11) | — | `tenantObjectName(ctx)` → `org:<orgId>:user:<userId>` |
| **Background work** (steps 12+) | — | every message/run/task carries a `TenantEnvelope` `{ orgId, userId, requestId }`, re-checked when handled |
| **Logs / traces** | observability on | log fields prefixed with `org:<orgId>` so no log line is ambiguous |

## Limits written down

- **Invitations without email.** The server sends no email. An invitation is
  accepted only for a signed-in user whose **verified email matches** the invite, on
  a signed-in page of the server (instruction 5). No one picks their own company.
- **Local Hyperdrive dev.** `cf` 1.3's typed `cloudflare.config.ts` accepts only
  `type` and `id` for a Hyperdrive binding, so local DB work uses
  `HYPERDRIVE_LOCAL_CONNECTION_STRING` in `.dev.vars` and the real database is tested
  with PGlite (see `test/`).
- **Closing a company** (future): a company's data lives in several stores (Neon
  rows or its own database, KV keys under its prefix, later Durable Objects), so
  closing must reach all of them and be recorded in the audit log.

## Proof (filled in after instruction 7)

The cross-tenant suite in `test/tenancy/` acts as company A and tries to reach
company B every way. It has two parts:

- **`cross-tenant.db.mjs`** (real Postgres via PGlite, as `app_connector`): models a
  **shared** database with two shared-tier companies (`co-a`, `co-shared-b`) and a
  separate **dedicated** database for the enterprise company (`co-ent`).
- **`access.test.ts`** (Workers runtime, miniflare D1): the membership plane.

All attempts fail (`npm test` → **50 passing**: 18 Workers-runtime + 32 PGlite/node):

| Attempt by company A | Result |
| --- | --- |
| Guess a real `co-shared-b` order id | Only ever returns co-a's own row (ids are per-company); never co-shared-b's — RLS |
| Run a query with its `WHERE org_id` removed | Returns only co-a's rows — forced RLS still fences it |
| Insert a row tagged as `co-shared-b` | Refused by the `WITH CHECK` policy |
| Query with no company set (`set_config` missing) | Fails closed — zero rows |
| Reach the enterprise company `co-ent` from the shared connection | Zero rows — co-ent lives in a different database entirely |
| Read co-a's cached settings under co-b's KV key | Keys never collide (`org:<orgId>:settings`); miss |
| Resolve a company the user doesn't belong to | Impossible — the company comes from the user's own membership, no input steers it |
| Call after being removed from the company | Denied — membership re-checked each request, resolves to `null` |

The planted-bug proof for the data layer also lives in `test/db/rls.db.mjs` (a tool
with its `WHERE` removed is still blocked by RLS; `app_connector` is `NOBYPASSRLS`),
carried forward from step 6.

> **Note on the dedicated tier.** The enterprise database is modelled with a second
> PGlite instance in tests. Exercising it against a real dedicated Neon database +
> its own Hyperdrive config is done live in instruction 8 once the enterprise tier
> is provisioned; until then every company is shared-tier and the enterprise code
> path is covered by the router unit tests and this PGlite model.
