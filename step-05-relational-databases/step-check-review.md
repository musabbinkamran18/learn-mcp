# Step 05 — Claude's review: leads to check yourself

This is the AI half. The code half's findings are in `step-check.md` (saved, unedited).
I never give a grade or a pass; the rubric in SUBMITTING.md and the grader decide.

## Caveat: the code half is partly unreliable in this environment

`selftest` failed 3 of 38 checks here:
- `--run reports a passing typecheck` — the checker can't invoke `npm` on this Windows
  setup (`[WinError 2]`), so its `--run` rows (typecheck/tests) say code 127, which is an
  environment failure, **not** a real test failure.
- two report-sealing checks.

So do **not** trust the code half's `--run` rows. I verified the real state directly:
`npm run typecheck` is clean and `npm test` passes **18 tests** (11 Workers-runtime auth +
7 PGlite DB, including a cross-tenant no-bleed test).

## The code's exceptions, explained

- **Live server says 403, not 401 (`--live`).** False negative. The checker uses Python's
  `urllib`; Cloudflare's edge blocks that user-agent with **Error 1010 ("Access denied",
  `cf-mitigated`)** before it reaches the Worker. Proven: a **browser** user-agent on the
  same request gets `401` with
  `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource"`
  and `{"error":{"message":"missing authorization header"}}`. Real clients (Claude,
  ChatGPT, curl, browsers) are not blocked — which is why the connector works in both.
  **Lead for the learner:** the grader runs the same Python checker, so Bot Fight Mode on
  your Cloudflare account can cost you the automated live-check point. Consider turning it
  off for this Worker; your `claude.png`/`chatgpt.png` are the real evidence either way.
- **`npm run typecheck`/`npm test` code 127.** Environment (see caveat). Verified passing
  directly.
- **Lockfile "not committed" / "17 files not committed".** Expected — nothing is committed
  yet. `package-lock.json` is present and will be included when you commit.
- **Secrets in `.dev.vars` lines 4 and 9.** That file is **git-ignored** (confirmed), so it
  is never committed. The real Neon connection string was pasted in chat during setup —
  rotate the Neon password after submitting. Never commit `.dev.vars`.
- **Practice line.** `Practice: 1 _, 2 _, …` has no answers yet; the step-22 scorer reads
  letters. Not graded — fill it when you do the 15 practice questions.
- **Route line.** Fixed to one route (`FDE Hackathon`). Change it if that's not yours.

## Submission-checklist leads (the parts code can't judge)

- **Tenant isolation.** Looks sound: every business query is scoped by `$1 = auth.orgId`,
  resolved per request from the verified token via `getMembership` (D1), and no tool input
  takes an org/user id. `src/sales.ts` keys all joins on `org_id` too (e.g.
  `JOIN order_items oi ON oi.org_id = o.org_id`). The PGlite test
  `no cross-tenant bleed — each company sees only its own data` seeds a second org and
  proves scoping. Quote (`src/index.ts`): `const result = await client.query(q.sql, [auth.orgId]);`
- **No model-written SQL.** Confirmed: tools take an enum (`QUESTION_KEYS`,
  `COMPARISON_KEYS`), never a SQL string. Quote (`src/sales.ts`): the model "picks a named
  question, never writes SQL."
- **`compare_designs` reads the shared demo data.** Its `flatSql` reads
  `staging.flat_sales` (the bundled demo spreadsheet) and the normalized side is scoped to
  `$1`. It returns only small aggregates, no raw customer rows — fine, but know it is a
  teaching comparison on the reference dataset, not the caller's own flat data.
- **Works in both clients.** `claude.png` shows the tool chips (`describe_schema`,
  `answer_business_question`, `compare_designs`) and the schema table; `chatgpt.png` shows
  "Schema retrieved successfully". Good evidence.

## Ready to commit?

Nothing blocking from the code half (its fails are environment, git-state, or the
Cloudflare UA block) and no lead that needs fixing first. The one real nit (Route line) is
fixed. Decide the Bot Fight Mode question before the grader runs, and fill the Practice
line when you do the questions.
