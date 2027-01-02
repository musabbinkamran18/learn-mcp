# Step 12 — Claude's review: leads to check yourself

This sits beside the code report (`step-check.md`). It never overrides it. The code
report's pass/fail is the record; this is leads, with quotes, for you to judge.

> ⚠️ **The checker's self-test failed 3 of 38 on this Windows machine** (its own
> `--run` npm launcher and its report "seal"), so don't fully trust the code half's
> `--run` and `--live` lines. I corroborated those two by hand below.

## Corroborating the code report's two red lines

1. **Typecheck/tests "exited 127 / cannot find the file specified".** That is the
   checker failing to launch `npm` on Windows, not your code. I ran both directly in
   `step-12-queues/`:
   - `npm run typecheck` → **exit 0**
   - `npm test` → **24 vitest + 46 node DB + 10 retrieval + 10 widgets + 9 skills, 0 failures**
2. **Live "answered 403, not 401" and "no resource_metadata".** The checker's output
   shows mojibake (`resource_metadata="�"`), the same Windows encoding fault as its
   seal self-test. Direct probes prove the server is correct:
   - `GET /mcp` (no token) → **401** with `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource"`
   - `POST /mcp` (JSON-RPC initialize, no token) → **401** with the same header
   - `POST /mcp` with a made-up token → **401**
   - And decisively: **both Claude and ChatGPT completed the OAuth flow and called the
     tools**, which cannot happen without a proper 401 + resource metadata.

## Secrets (all in git-ignored files — will not be committed)

`git check-ignore` confirms `.dev.vars` and `.dev.vars.test` are ignored.
- `.dev.vars` line 1 `BETTER_AUTH_SECRET=…`, line 5 `DATABASE_URL=…` (owner + password),
  line 8 `HYPERDRIVE_LOCAL_CONNECTION_STRING=…` (app_connector password). Real, local only.
- `.dev.vars.test` line 2 `BETTER_AUTH_SECRET=test_only_dummy_secret_not_real_…` — a **dummy**.
- **Action:** the Neon `DATABASE_URL`/connector password and older tokens have been
  shown in chat during setup, so **rotate them after you submit** (new Neon password →
  update `.dev.vars` + re-run `cf hyperdrive edit`/secrets). They were never committed.

## Submission checklist — leads with evidence

- **Tenant envelope on every message; consumer re-checks before writing.** Verified:
  `tenantEnvelope(auth, crypto.randomUUID())` in `bulk_import_orders` (built from the
  verified token), and `handleImportMessage` calls `checkImportAuthority(env, envelope)`
  then writes through `forTenantCtx`. No tool takes a company/user id.
- **An import can't write into another company.** `test/tenancy/cross-tenant.db.mjs`:
  acting as co-a, inserting an `imports` or imported `orders` row tagged `co-shared-b`
  is refused by `WITH CHECK`. Passed.
- **Authority at run time: a test removes the user mid-import; remaining batches
  refused, not written.** `test/db/imports.db.mjs`: `checkImportAuthority` returns
  `allowed:false` for a removed user (stub D1), and `writeRefusal` writes **0 orders**
  while marking rows failed. Passed. *Judge for yourself:* this proves the refusal
  *write path*; the membership gate is unit-tested separately, not in one end-to-end
  `queue()` call (that needs real Neon + D1). Reasonable split, but it's your call
  whether that satisfies "removes the user mid-import" for the grader.
- **Works in Claude and ChatGPT with screenshots.** Claude: `claude.png` present,
  6 done / 4 failed, verified in Neon. ChatGPT: **`chatgpt.png` not saved yet** — save it.
- **NOTES.md starts with the live `/mcp` URL + 3-line reflection + file-uploads note.**
  All present.

## Your decisions

- Whether to commit `step-check.md` / `step-check-review.md` (these checker artifacts)
  — optional; they aren't required by the checklist.
- Whether the authority test split (gate unit-tested + refusal write-path tested)
  reads as "removes the user mid-import" strongly enough for you.
