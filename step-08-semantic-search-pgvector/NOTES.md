# Step 08 — Search by meaning with pgvector: answers that cite or abstain

**Live MCP URL:** https://learn-mcp-step-08.musab-odyssey.workers.dev/mcp

**Route:** FDE Hackathon (self-study) · **Hours:** in class 0 · at home ~6 · total ~6

## What I built

Gave the step 7 multi-tenant sales server search by meaning, inside the same Neon
database and the same forced row-level security as every other table:

- **`db/migrations/0006_pgvector_policies.sql`** — enables `pgvector`, adds
  `policy_documents` and `policy_passages` (`org_id`, `document_id`, `line`,
  `content`, `embedding vector(1024)`), and a `description` + `description_embedding`
  on `products`. All under the same forced RLS as migration 0004.
- **`db/migrations/0007_vector_indexes.sql`** — HNSW indexes for both vector
  columns. At this size Postgres ignores them (a full scan is fast and exact —
  `EXPLAIN` shows a sequential scan); they start to matter at many thousands of rows.
- **`src/embeddings.ts`** — an `embed()` helper that calls `@cf/baai/bge-m3` through
  the Worker's `AI` binding and fails loudly unless every vector has 1,024 numbers,
  plus a deterministic **test embedder** selected by `EMBEDDER=test` so unit tests
  and CI need no network or token.
- **Tools:**
  - `search_sales_policy` (read-only) — embeds the question, returns the three
    nearest passages for the signed-in company with **document, line and
    similarity**, and **abstains** below the threshold instead of offering the
    closest wrong rule.
  - `find_products` (read-only) — finds products by the meaning of their
    descriptions ("something to keep food fresh" → Cling Film Roll).
  - `add_policy_document` (**admin only**) — splits a document into one passage per
    rule, embeds them through the `AI` binding, and replaces the previous version in
    one transaction.
- **`scripts/policies.mjs` + `scripts/embed.mjs`** — two companies' policies
  (profile `a`: discounts up to 25%; profile `b`: up to 15%), loaded one passage
  per rule by `npm run embed <orgId> <a|b>`.
- **`evals/retrieval.json` + `scripts/eval-retrieval.mjs`** — the retrieval question
  set and scorer, wired into `npm test` (CI).

## Infrastructure created for this step

- **D1 auth database** `learn-mcp-step-08-auth` (its own, separate from earlier steps).
- **Neon branch** `step-08` with all seven migrations and the `app_connector` role
  (NOBYPASSRLS).
- **Hyperdrive** `learn-mcp-step-08`, query **caching disabled**.
- **KV namespace** `learn-mcp-step-08-settings`.
- **Workers AI** via the `AI` binding (the Worker embeds questions with no token);
  the local `npm run embed` script uses a separate `WORKERS_AI_API_TOKEN`.

## Retrieval measurement

`npm run eval:retrieval` runs 12 questions, six per company (five answerable + one
off-topic), each with the expected document and line or `abstain`.

| Run | found-in-the-top-three | correct abstentions | threshold |
| --- | --- | --- | --- |
| CI (deterministic test embedder) | 10 / 10 | 2 / 2 | 0.4 |
| Real model (`bge-m3`, `-- --real`) | 10 / 10 | 2 / 2 | **0.6** |

**Threshold = 0.6**, tuned on the real model: answerable questions scored 0.78–0.88
and an off-topic question ("office opening hours") scored 0.47, so 0.6 cleanly
abstains on the off-topic question while keeping every real answer. The test
embedder has a different score scale, so the CI eval uses its own fixed threshold
(0.4) purely as a regression guard. CI fails if either number drops.

## Tenant isolation

- Passages, embeddings and product descriptions all carry `org_id` and live under
  the **same forced row-level security** as every other business table.
- Every search runs inside `forTenantCtx` (the company set per transaction), so the
  nearest-neighbour query only ever sees the signed-in company's rows; the SQL also
  carries `WHERE org_id = $1` as a second guard.
- **Cross-tenant test** (`test/search/policy-search.db.mjs`): company A searches the
  exact question company B has the single closest match for, and **never** receives
  B's passage (same for products); a search with no company set returns nothing
  (fail closed). `npm test` → all passing.

## Live verification (two companies, two clients)

- **`claude.png`** — Company A ("Odyssey's Company") in Claude: the discount question
  cites **discounts line 2 → up to 25% over 100,000**, `find_products` returns the
  Cling Film Roll, and "office opening hours" **abstains**.
- **`chatgpt.png`** — the same prompt in ChatGPT: cites the rule, finds the product
  (match 0.738), and the office-hours question is **"Not available"** (abstains).
- **`claude-company-b.png`** — Company B ("Kamran Shezad's Company") in Claude: the
  **same** discount question cites **discounts line 2 → up to 15% over 150,000** —
  a different, correctly-cited rule for a different company. This is the per-company
  proof: one question, each company's own policy.

## Practice

Practice: 1 C, 2 B, 3 A, 4 D, 5 C, 6 A, 7 C, 8 B, 9 A, 10 D, 11 C, 12 D, 13 C, 14 C, 15 A

## Reflection

- **What I learned:** Search by meaning is just another tenant read, so it has to
  obey the same fence — `org_id` on every row, forced RLS, the company set per
  transaction. The vector `<=>` operator gives a distance, not a score, so smaller
  is closer and the query orders ascending. The biggest idea was that a confident
  wrong answer is worse than no answer: returning a cited passage lets a person
  check it, and abstaining below a threshold turns "the closest wrong rule" into
  "the policies don't cover this."
- **What was hard and how I got past it:** Tuning the threshold. The deterministic
  test embedder and the real `bge-m3` model put their similarities on different
  scales, so one constant couldn't serve both — a value that passed CI let an
  off-topic question through on the real model. I ran the eval against the real
  model (`-- --real`), saw answerable questions at 0.78–0.88 and the off-topic one
  at 0.47, and set the tool threshold to 0.6, keeping a separate fixed threshold for
  the CI regression guard. The other subtlety was that question and passages must be
  embedded by the **same** model, or the numbers aren't comparable.
- **What I will learn next on my own:** When search by words (full-text) is worth
  adding beside search by meaning for exact codes and SKUs, and how to watch the
  HNSW index actually get used with `EXPLAIN` as a table grows past a few thousand
  passages — including how a per-company filter interacts with an approximate index.
