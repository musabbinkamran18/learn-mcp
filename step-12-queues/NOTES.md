# Step 12 — Background bulk imports with Queues

**Live MCP URL:** https://learn-mcp-step-12.musab-odyssey.workers.dev/mcp

**Route:** FDE Hackathon (self-study) · **Hours:** in class 0 · at home ~6 · total ~6

## What I built

Gave the sales server a way to load a client's back catalogue of orders without
timing out a tool call: `bulk_import_orders` (the **producer**) validates a CSV,
records the import and puts the rows on a **Cloudflare Queue**, then answers at
once with an import ID; the **same Worker** that serves `/mcp` drains the queue in
the background (the `queue()` handler, the **consumer**), writing each row to Neon.
`get_import_status` reports progress and the rows that failed and why.

- **`bulk_import_orders` (producer).** Takes CSV text with the header
  `customer_id,product_id,quantity,order_date`. It checks the header and the size
  limits (**128 KB**, **2,000 rows** — the CSV travels in the tool call, so it has
  to stay small), records an `imports` row for the signed-in company, records any
  rows that fail to **parse** as failed immediately, then splits the good rows into
  messages of 50 and `sendBatch`es them to the queue, each wrapped in the **step 7
  tenant envelope**. Returns the import ID straight away.
- **`queue()` consumer (`src/consumer.ts`).** For each message it re-checks who the
  work is for, then writes the rows to Neon **idempotently**, recording each row
  `done` (with its new order id) or `failed` (with a reason). One consumer handles
  both the import queue and its **dead-letter queue**; the handler tells them apart
  by the batch's queue name.
- **`get_import_status`.** Returns rows done, rows failed with reasons (the first 20,
  then "…and N more"), and whether the import has finished — for the signed-in
  **user's** imports only. Omit the id to list recent imports.

## How the queue is wired (producer + consumer, one Worker)

- **Producer binding** in `cloudflare.config.ts`: `ORDER_IMPORTS =
  bindings.queue({ name: "learn-mcp-step-12-order-imports" })`, typed in the code
  as `Queue<ImportMessage>`.
- **Consumer triggers**: `triggers.queue({ name: order-imports, deadLetterQueue:
  …-dlq, maxBatchSize: 10, maxBatchTimeout: 5, maxRetries: 3, maxConcurrency: 1 })`
  plus a second `triggers.queue` for the DLQ. The step number is in the queue names
  so a later step that copies this config can't steal this step's messages (a queue
  has exactly one consumer Worker).
- **`maxConcurrency: 1`** on purpose: imports run in the background and don't need
  many parallel writers, and serializing them keeps per-company order-id allocation
  (`MAX(order_id)+1`) correct and is gentle on Neon (book lesson 19.17).

## Idempotency (at-least-once delivery)

A queue delivers each message **at least once**, so every write is idempotent:

- `import_rows` has primary key **(org_id, import_id, row_number)** — a redelivered
  message carries the same row_number, so recording it again is a no-op.
- `orders` gained `import_id` / `import_row` columns and a **partial unique index**
  on (org_id, import_id, import_row). The consumer inserts the order with
  `ON CONFLICT … WHERE import_id IS NOT NULL DO NOTHING RETURNING order_id`: a row
  back means it was new (insert its line), nothing back means a redelivery (do
  nothing). Orders created by hand leave these NULL and are untouched.
- A new import uses a new `import_id`, so re-importing only the corrected rows is
  independent and safe.
- Proven by a test: delivering the same message twice creates the order **once**.

## Batch isolation (one bad row doesn't sink the good ones)

Each row is written inside a **SAVEPOINT**. A row with a data problem (unknown
customer/product) is rolled back to its savepoint and recorded `failed` with a
reason, while the other rows in the message still commit — so "one failure sends
the whole batch back" can't happen. Only an unexpected (infrastructure) error
rethrows, which **retries the whole message**; after `maxRetries` it goes to the
DLQ, whose consumer marks those rows failed so the import still finishes instead of
hanging.

## Infrastructure created for this step

- **D1 auth database** `learn-mcp-step-12-auth` (`43ed0851…`), its own. New D1 → new
  `org_id` on sign-in, so I re-seeded (below).
- **KV namespace** `learn-mcp-step-12-settings` (`0326aaa2…`), its own.
- **New Neon branch `step-12`**, created from the `step-10` branch. Unlike step 11
  (which added no migration and reused step 10's branch), step 12 **adds a Neon
  migration** — `0009_order_imports.sql` (the `imports` and `import_rows` tables and
  the `orders` import columns) — so it gets its own branch, and the migration runner
  applied only `0009` (0001–0008 came with the branch copy).
- **Hyperdrive config** `learn-mcp-step-12-cache` (`059804a9…`), query caching off,
  pointing at the `step-12` branch's `app_connector` (NOBYPASSRLS) role.
- **Queue** `learn-mcp-step-12-order-imports` and **dead-letter queue**
  `learn-mcp-step-12-order-imports-dlq`.
- **Workers AI** via the `AI` binding (unchanged).

Org `wBkWB1pytLmcnDEiyqi3PafHf3szHaie` ("Odyssey's Company") seeded into the
`step-12` branch: 5 categories, 12 products, 8 customers, 44 orders, 55 order items.

## Tenant isolation

- **Every queue message carries the tenant envelope** (`orgId`, `userId`,
  `requestId`), built from the **verified token** in the producer — never from a
  row's contents. The consumer reads the company and user from the envelope, so a
  `company` column in the CSV could never decide whose data is written.
- **The consumer writes through `forTenantCtx`** (the step 7 tenant router): the
  company is set per transaction and forced row-level security applies, exactly like
  the interactive tools.
- **Cross-tenant test** (`test/tenancy/cross-tenant.db.mjs`): acting as co-a, an
  attempt to write an `imports` header **or** an imported `orders` row tagged as
  co-shared-b is refused by `WITH CHECK`. The whole cross-tenant suite still passes.

## Authority at run time

Background work can run long after the request that started it, by which time the
user may have been **removed or moved**. So right before writing, the consumer
re-checks the user's **current** membership in the envelope's company
(`getMembershipInOrg`, reading D1). If it's gone, the import is **refused**: no
order is written, the import is marked `refused`, and its rows are recorded failed
with a reason. Tested two ways: `checkImportAuthority` returns `allowed: false` for
a removed user (stub D1), and `writeRefusal` writes **zero** orders while marking
the rows failed (PGlite).

## Tests

- `test/db/imports.db.mjs` (PGlite, the real write path): happy path, **idempotent
  redelivery**, **batch isolation** (one bad row, the good ones still written),
  **authority refusal** (no orders written), completion marking, and CSV parsing.
- `test/tenancy/cross-tenant.db.mjs`: added the cross-tenant import-isolation test.
- Full suite green: **vitest 24**, **db 46** (incl. the new import + cross-tenant
  tests), **retrieval 10/10**, **widgets 10**, **skills 9**; `typecheck` clean.

## Live verification (two clients)

- **`claude.png`** — in **Claude**: imported a 10-row CSV (6 good rows, 2 rows
  naming a missing product/customer, 2 malformed). Claude called `bulk_import_orders`,
  then polled `get_import_status` until it finished: **6 of 10 imported, 4 failed** —
  *product 9999 not found*, *customer 9999 not found*, *invalid quantity "0"*,
  *3 columns instead of 4*. The blank-date row was dated today by the consumer.
  Verified directly in Neon: the import header is `completed`, `import_rows` holds 6
  `done` + 4 `failed`, and exactly **6 orders** carry this import id.
- **`chatgpt.png`** — in **ChatGPT** (custom MCP server, connected to the step-12
  `/mcp` URL): `bulk_import_orders` returned an import id (`17f44f2c…`) and
  **"Import started — processing in the background"** at once; `get_import_status`,
  polled a few seconds later, showed the two **parse** failures already (rows 9 and
  10) while the other 8 rows were still queued — the async design in action. The
  import then finished in Neon exactly like Claude's: header `completed`, **6 done /
  4 failed**, 6 orders created. (ChatGPT first needed the connector pointed at the
  new step-12 URL — each step is its own Worker — after which the tools appeared.)

## Looking ahead: file uploads

In this step the CSV travels as **text inside the tool call**, so it passes through
the model's context and is capped at 128 KB / 2,000 rows. With MCP's experimental
**File Uploads extension**, `bulk_import_orders` would instead hand the client a
**pre-signed upload target** (for example Cloudflare R2 under an `org:<orgId>:` key);
the client sends the file straight there over HTTPS, the server reads it from R2 and
queues the rows, and the bytes never pass through the model — so the size cap could
rise to full order books (the Nafees Traders 30,000-row / 4 MB case).

## Practice

Practice: _not answered yet_

## Reflection

- **What I learned:** where long or bursty work belongs in a stateless MCP server —
  not in a tool call (which times out and leaves a half-finished import) but on a
  **queue**, drained by the same Worker in the background. The two ideas that make it
  safe are **at-least-once delivery → idempotent writes** (a natural key, here
  (import_id, row_number), and `ON CONFLICT DO NOTHING`) and **re-checking authority
  at run time**, because the user who started the import may be gone by the time a
  row is written.
- **What was hard and how I got past it:** two things. `ON CONFLICT` on a **partial**
  unique index failed with "no unique constraint matching" until I restated the index
  predicate (`… WHERE import_id IS NOT NULL`) in the clause so Postgres could infer
  the arbiter. And keeping one bad row from rolling back a whole batch — solved with a
  **SAVEPOINT per row**, so a data failure is undone and recorded while its neighbours
  still commit, which the mixed-batch test pins down.
- **What I will learn next on my own:** when a job has **ordered steps and waits**
  (approvals, a deadline, one report at the end) a queue isn't enough — that's a
  **Workflow** (step 13), and I want to see how `step.waitForEvent` with a timeout and
  per-step retries replaces the hand-rolled retry/DLQ bookkeeping I wrote here.
