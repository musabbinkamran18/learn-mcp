# Step 06 — Claude's review: leads to check yourself

This is the AI half. The code half's findings are in `step-check.md` (saved, unedited).
I never give a grade or a pass; the rubric in SUBMITTING.md and the grader decide.

## Caveat: the code half is partly unreliable in this environment

`selftest` failed 3 of 38 checks here, the same three as step 5:
- `--run reports a passing typecheck` — the checker can't spawn `npm` on this Windows
  setup (`[WinError 2]`), so its `--run` rows (typecheck/tests) report code 127, an
  **environment** failure, not a real test failure.
- two report-sealing checks (environmental).

So do **not** trust the code half's `--run` rows. I verified the real state directly:
`npm run typecheck` is clean and `npm test` passes **30 tests** — 11 Workers-runtime auth
tests + 19 PGlite DB tests (the data matrix, the NOBYPASSRLS check, the three planted
bugs, and the query check).

## The code's exceptions, explained

- **Live server says 403, not 401, and no resource_metadata (`--live`).** False negative,
  the same Cloudflare Bot Fight Mode block as step 5. Proven here: a request with a
  **Python-urllib** user-agent gets **403** (Cloudflare mitigates it before it reaches the
  Worker), while the **identical** request with a **browser** user-agent gets **401** with
  `WWW-Authenticate: Bearer resource_metadata="https://learn-mcp-step-06.musab-odyssey.workers.dev/.well-known/oauth-protected-resource"`.
  The OAuth chain is healthy end to end (`/.well-known/oauth-protected-resource` → 200,
  `/api/auth/.well-known/oauth-authorization-server` → 200), and it connects in Claude and
  ChatGPT. **Lead:** the grader runs the same Python checker, so turn **Bot Fight Mode off**
  for this Worker (Cloudflare dashboard → Security → Bots) before grading, or you can lose
  the automated live-check point. Your `claude.png`/`chatgpt.png` are the real evidence.
- **`npm run typecheck`/`npm test` code 127.** Environment (see caveat). Verified passing.
- **Lockfile "not committed" / "16 files not committed".** Expected — nothing is committed
  yet. `package-lock.json` is present and will be included when you commit.
- **Secrets in `.dev.vars` lines 6 and 20, and `.dev.vars.test` line 2.** All three files
  are **git-ignored** (confirmed: `git check-ignore` lists them), so they are never
  committed. `.dev.vars` holds the owner `DATABASE_URL` and `BETTER_AUTH_SECRET`;
  `.dev.vars.test` holds a dummy test-only secret. **Rotate** the `app_connector` password
  (it appeared in the terminal output in chat) and the owner password after you submit, the
  same way you did the Neon password in step 5.
- **Practice line.** `Practice: 1 _, 2 _, …` has no answers yet; the step-22 scorer reads
  letters. Not graded — fill it when you do the 15 practice questions.

## Submission-checklist leads (the parts code can't judge)

- **Row-level security forced on every business table.** `0004_roles_and_rls.sql` runs
  `ENABLE` **and** `FORCE ROW LEVEL SECURITY` on all five tables with a `FOR ALL` policy,
  `USING (org_id = current_setting('app.tenant_id', true))` and the same `WITH CHECK`. The
  connector role is created `NOBYPASSRLS` and a test reads `rolbypassrls` and fails if true.
  Quote (`test/db/rls.db.mjs`): `assert.equal(r.rows[0].rolbypassrls, false);`
- **The data matrix and query check caught each planted bug.** `test/db/rls.db.mjs` proves:
  bug 1 (`WITH CHECK (true)`) and bug 2 (no `set_config`) are caught by the data matrix,
  and bug 3 (a query missing its `org_id` filter) is **not** caught by the matrix but is
  caught by the query check. NOTES.md's table says which check catches which bug.
- **Tenant isolation.** Every tool runs through `forTenant` (`src/db.ts`), which sets the
  company per transaction from the verified token, never from tool input. Quote
  (`src/db.ts`): `await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);`
  No tool input takes an org/user id (code check: yes). The seed script is two-phase because
  forced RLS filters the owner too — check that this matches your understanding.
- **Hyperdrive, caching off.** The Worker holds only the `HYPERDRIVE` binding (no connection
  string); `cf hyperdrive edit … --caching-disabled` set `"disabled": true`. A tool
  returning data is itself proof the request went through Hyperdrive.
- **Works in both clients.** `claude.png` and `chatgpt.png` are committed in the folder.

## Your decisions

- **The auth-handler fix I made while debugging the 500.** `src/index.ts` now does
  `return await envStorage.run(env, () => auth.handler(request));` inside a try/catch,
  where step 5 had `return envStorage.run(...)` without `await`. Un-awaited, the sign-up
  response wasn't produced inside the env context and threw on a cold isolate (HTTP 500 /
  error 1101). Read that block and make sure you understand and agree with the change — it
  is yours to keep or revisit.
- **cf 1.2 Hyperdrive + local dev.** The typed `cloudflare.config.ts` accepts only `type`
  and `id` for a Hyperdrive binding (no `localConnectionString`/`remote`), so local DB dev
  goes through a throwaway string in `vitest.config.ts` and the real DB is tested with
  PGlite. NOTES.md records this. Decide if that trade-off is fine for you.
- **Fill the Practice line** when you answer the 15 questions.

## Ready to commit?

Nothing blocking from the code half (its fails are environment, git-state, git-ignored
secret files, or the Cloudflare UA block). The one real nit it found — `FORCE ROW LEVEL
SECURITY` written with a double space so the literal check missed it — is fixed, and the
rule now reads `yes`. Turn off Bot Fight Mode before the grader runs, and rotate the two
passwords that passed through chat after you submit.
