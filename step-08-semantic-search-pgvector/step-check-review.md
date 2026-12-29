# Step 08 — Claude's review: leads to check yourself

The code half's findings are in `step-check.md` (saved, unedited). I never give a
grade or a pass; the rubric in SUBMITTING.md and the grader decide.

## The code half's "no" results are all environmental or git-state — not real failures

- **`npm run typecheck` / `npm test` exited 127 ([WinError 2]).** The checker can't
  spawn `npm` on this Windows setup — the same issue as steps 5–7. I ran both
  directly: **typecheck is clean**, and **`npm test` passes** — 18 Workers-runtime +
  35 PGlite/node tests, plus the retrieval eval (10/10 found, 2/2 abstain). Don't
  trust the `--run` rows; the real state is green.
- **Lockfile "no" and "19 files not committed."** Expected — nothing is committed
  yet. `package-lock.json` is present in the folder and will be included when you
  commit.
- **Secrets in `.dev.vars` and `.dev.vars.test`.** Both files are **git-ignored**
  (so is `.deploy-secrets`), so they are never committed. See rotation note below.
- **Live server "403, no resource_metadata."** A transient Cloudflare Bot Fight Mode
  block of the checker's request. Verified directly: both a Python-style UA **and** a
  browser UA get **401** with
  `WWW-Authenticate: Bearer resource_metadata="…/.well-known/oauth-protected-resource"`,
  and it connects in Claude and ChatGPT. If the grader's automated check ever trips
  the 403, turn Bot Fight Mode off for this Worker (dashboard → Security → Bots).

## Submission-checklist leads (the parts code can't judge)

- **Retrieval measured and in CI.** `npm run eval:retrieval` is wired into `npm test`.
  Found-in-top-three 10/10 and abstentions 2/2 on both the deterministic test
  embedder (threshold 0.4) and the real `bge-m3` model (threshold 0.6). The 0.6
  threshold was tuned on the real model (answerable 0.78–0.88, off-topic 0.47) — the
  reasoning is in `NOTES.md`.
- **Tenant isolation under forced RLS.** `0006` enables + forces RLS on
  `policy_documents` and `policy_passages` with the same `USING`/`WITH CHECK` policy
  as `0004`; product embeddings sit on the already-fenced `products` table. The
  cross-tenant test (`test/search/policy-search.db.mjs`) proves company A never gets
  company B's passage or product even when B holds the single closest match, and a
  search with no company set returns nothing.
- **Cites or abstains.** `search_sales_policy` returns document + line + similarity,
  and abstains below 0.6 with a message telling the model not to guess. Proven live
  in both clients (the office-hours question abstains in `claude.png` and
  `chatgpt.png`).
- **Per-company answers.** `claude.png` (Company A, 25% / 100,000) vs
  `claude-company-b.png` (Company B, 15% / 150,000): the same question, each
  company's own cited rule. `chatgpt.png` shows the same working in ChatGPT.

## Your decisions / to do before grading

- **Rotate the exposed credentials after you submit:** the `app_connector` password
  (`astrongpassword`) and the owner `DATABASE_URL` password both passed through chat,
  and the `WORKERS_AI_API_TOKEN` appeared in a screenshot — delete/rotate all three.
- **Fill the Practice line** in `NOTES.md` when you answer the 15 questions.
- **Make the Reflection yours** — it's written in your voice from what we did; read it
  and adjust anything that doesn't sound like you.
- **Bot Fight Mode:** optional, but turning it off avoids a transient 403 on the
  grader's automated live-check.

## Ready to commit?

Nothing blocking from the code half — every stack and tenancy rule reads `yes`, and
the "no" rows are environment, git-state, or git-ignored secret files. Tests and the
eval pass, the server works live in both clients for two companies, and isolation is
proven by a test and by the screenshots.
