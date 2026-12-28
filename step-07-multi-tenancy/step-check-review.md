# Step 07 — Claude's review: leads to check yourself

This is the AI half. The code half's findings are in `step-check.md` (saved, unedited).
I never give a grade or a pass; the rubric in SUBMITTING.md and the grader decide.

## Caveat: the code half is partly unreliable in this environment

`selftest` failed 3 of 38 checks here, the same three as steps 5 and 6:
- `--run reports a passing typecheck` — the checker can't spawn `npm` on this Windows
  setup (`[WinError 2]`), so its `--run` rows (typecheck/tests) report code 127, an
  **environment** failure, not a real test failure.
- two report-sealing checks (environmental).

So do **not** trust the code half's `--run` rows. I verified the real state directly:
`npm run typecheck` is clean and `npm test` passes **50 tests** — 18 Workers-runtime
(auth/discovery, the tenant resolution and tier routing, and the membership-plane
cross-tenant suite) + 32 PGlite/node (the data matrix, the three planted bugs, the
query check, and the data-plane cross-tenant suite).

## The code's exceptions, explained

- **Live server says 403, not 401, and no resource_metadata (`--live`).** False negative,
  the same Cloudflare Bot Fight Mode block as step 6. Proven here: a request with a
  **Python-urllib** user-agent gets **403** (Cloudflare mitigates it before it reaches the
  Worker), while the **identical** request with a **browser** user-agent gets **401** with
  `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-07.musab-odyssey.workers.dev/.well-known/oauth-protected-resource"`.
  Both `/.well-known/oauth-protected-resource` and
  `/api/auth/.well-known/oauth-authorization-server` return 200, and it connects in
  Claude and ChatGPT. **Lead:** the grader runs the same Python checker, so turn **Bot
  Fight Mode off** for this Worker (Cloudflare dashboard → Security → Bots) before
  grading, or you can lose the automated live-check point. Your three screenshots are
  the real evidence.
- **`npm run typecheck`/`npm test` code 127.** Environment (see caveat). Verified passing.
- **"17 files not committed."** Expected — nothing is committed yet. The lockfile and
  all source are present and will be included when you commit.
- **Secrets in `.dev.vars` lines 6 and 20, and `.dev.vars.test` line 2.** All three files
  are **git-ignored** (confirmed: `git check-ignore` lists them), so they are never
  committed. `.dev.vars` holds the owner `DATABASE_URL` and `BETTER_AUTH_SECRET`;
  `.dev.vars.test` holds a dummy test-only secret. **Rotate** the `app_connector`
  password (it appeared in the terminal output in chat as a weak value) and the owner
  password after you submit.
- **Practice line.** `Practice: 1 _, 2 _, …` has no answers yet; not graded.

## Submission-checklist leads (the parts code can't judge)

- **TENANCY.md has the comparison, the decision and the results.** It compares the three
  models across isolation, cost, migrations, noisy neighbours, backups/PITR, compliance
  and scale, chooses shared+RLS with a dedicated tier for enterprise, and the Proof
  section holds the cross-tenant results table. Check the decision reasoning reads the
  way you'd defend it to a client (it leans on the book's "move one out for a reason you
  can write down" — your reason is the retailer's compliance contract).
- **The company comes only from the verified token.** Quote (`src/index.ts`):
  `const authCtx = await resolveTenant(env, userId);` and `resolveTenant` reads
  membership from D1 each request. A source-scan test enforces that no tool input is
  named like a company/user id (`no tool accepts a company or user id as input`).
- **Row-level security forced on every business table.** `0004` and `0005` both run
  `ENABLE` **and** `FORCE ROW LEVEL SECURITY` with a `FOR ALL` policy on
  `current_setting('app.tenant_id', true)`. The connector role is `NOBYPASSRLS` and a
  test reads `rolbypassrls` and fails if true.
- **Tenant router hides the tier.** Quote (`src/db.ts`): `forTenantCtx` selects the
  Hyperdrive binding from `ctx.hyperdriveBinding` (resolved from the D1 `tenant`
  registry), so no tool sees the tier. Confirm you're comfortable that the enterprise
  binding is optional and only activates when provisioned.
- **Cross-tenant suite passes for a shared and a dedicated company.** `test/tenancy/`
  models a shared database (two shared companies) and a separate dedicated database, and
  every cross-company attempt fails. The dedicated tier is **modelled with a second
  PGlite instance**, not a real Neon database — decide whether you want to provision the
  real dedicated database before grading or rely on the test model (the checklist is met
  either way; shared tier is live).
- **Works in both clients, two companies.** `claude.png` (Company A, 43 orders),
  `chatgpt.png` (ChatGPT), `claude-company-b.png` (Company B: no orders, order 1043 not
  found). This is the isolation evidence; confirm the Company B shot clearly shows the
  empty result and the refused 1043 lookup.

## Your decisions

- **Enterprise tier: live or test-proven?** Shared tier is deployed; the dedicated tier
  is coded and proven by tests but no real second Neon database exists yet. Either is
  acceptable for the checklist — decide based on how strong a demo you want.
- **The cold-start "Bad Gateway".** The first DB request after a deploy or a new company
  can 502 once because the Hyperdrive connection is cold; the retry succeeds. Decide if
  you want to warm it before the grader hits it (one dummy tool call after deploy).
- **Fill the Practice line** when you answer the 15 questions.
- **Make the Reflection yours.** It's written in your voice from what we did — read it and
  adjust anything that doesn't sound like you.

## Ready to commit?

Nothing blocking from the code half (its fails are environment, git-state, git-ignored
secret files, or the Cloudflare UA block). Every stack and tenancy rule reads `yes`,
including the step-7 ones: no tool takes a company/user id, forced RLS, no BYPASSRLS,
`set_config` per transaction, only the tenant/data module imports the driver, and a
cross-tenant suite is present. Turn off Bot Fight Mode before the grader runs, and
rotate the two passwords that passed through chat after you submit.
