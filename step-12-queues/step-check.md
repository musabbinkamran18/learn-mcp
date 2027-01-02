# Checker report: step check of step-12-queues

Made by the work-checker skill (scripts/check.py). No AI: the same files always give the same report. Saved unedited; to change it, run the check again.

**Read:** `step-12-queues\README.md` (its Submission checklist); the files in `step-12-queues`; git (tracked files, tags, changes); `npm run typecheck`, `npm test` and the architecture check; the live /mcp URL, called without signing in

## Exceptions to look into (13)

- [ ] Files the step asks for: `chatgpt.png` is missing
- [ ] NOTES.md: no `Route:` line, or more than one route left in it (layout in docs/notes-template.md)
- [ ] NOTES.md: no `Hours:` line with numbers (layout in docs/notes-template.md)
- [ ] NOTES.md: no `Practice:` line: step 22's scorer reads it (not graded)
- [ ] Git: no package-lock.json committed: pin versions
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it
- [ ] Secrets: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it
- [ ] Typecheck, tests and architecture (--run): `npm typecheck` exited with code 127. What it said: [WinError 2] The system cannot find the file specified
- [ ] Typecheck, tests and architecture (--run): `npm test` exited with code 127. What it said: [WinError 2] The system cannot find the file specified
- [ ] The live server (--live): it answered HTTP 403, not 401: clients only start sign-in on a 401
- [ ] The live server (--live): no `resource_metadata="…"` in the WWW-Authenticate header, so Claude and ChatGPT can't find where to sign in

## What the code checked

**Files the step asks for**

| Check | Result |
| --- | --- |
| `package.json` | yes |
| `cloudflare.config.ts` | yes |
| `tsconfig.json` | yes |
| `NOTES.md` | yes |
| `claude.png` | yes |
| `chatgpt.png` | **no**: `chatgpt.png` is missing |
| `.dev.vars.example` | yes |

**NOTES.md**

| Check | Result |
| --- | --- |
| NOTES.md starts with the live /mcp URL | yes |
| The URL is this step's Worker | yes |
| A Route line (one route kept) | **no**: no `Route:` line, or more than one route left in it (layout in docs/notes-template.md) |
| An Hours line with your hours | **no**: no `Hours:` line with numbers (layout in docs/notes-template.md) |
| Practice answers line (`Practice: 1 B, 2 D, …`) | **no**: no `Practice:` line: step 22's scorer reads it (not graded) |
| Reflection: what you learned | yes |
| Reflection: what was hard and how you got past it | yes |
| Reflection: what you will learn next on your own | yes |

**Git**

| Check | Result |
| --- | --- |
| `.dev.vars` (local secrets) is not committed | yes |
| `.env` is not committed | yes |
| `node_modules/` is not committed | yes |
| `.wrangler/` is not committed | yes |
| `.cloudflare/` is not committed | yes |
| `dist/` (build output) is not committed | yes |
| A lockfile is committed | **no**: no package-lock.json committed: pin versions |
| Tag step-12-done | not checked: not tagged yet: tag the commit in GitHub Desktop once the step is finished |
| Everything is committed | not checked: 19 changed or new file(s) not committed yet (review them in GitHub Desktop) |

**Secrets**

| Check | Result |
| --- | --- |
| `step-12-queues\.dev.vars` line 5 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-12-queues\.dev.vars` line 8 | **no**: looks like a Postgres connection string with a password: if it is real and was ever committed, rotate it, then remove it |
| `step-12-queues\.dev.vars` line 1 | **no**: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it |
| `step-12-queues\.dev.vars.test` line 2 | **no**: looks like a secret assigned in code or config: if it is real and was ever committed, rotate it, then remove it |

**The bootcamp's stack and tenancy rules (AGENTS.md)**

| Check | Result |
| --- | --- |
| No wrangler config: the step is configured in cloudflare.config.ts | yes |
| No wrangler dependency | yes |
| compatibilityDate is set in cloudflare.config.ts | yes |
| No nodejs_compat flag (on by default from 2026-08-04) | yes |
| The Worker is named learn-mcp-step-12 | yes |
| No earlier step's name left in the config | yes |
| MCP SDK v2 (@modelcontextprotocol/server), not v1 | yes |
| No deprecated McpAgent class | yes |
| The server uses createMcpHandler | yes |
| Zod 4 is a dependency | yes |
| Input schemas are wrapped in z.object(...) | yes |
| package.json has a `dev` script | yes |
| package.json has a `deploy` script | yes |
| package.json has a `typecheck` script | yes |
| package.json has a `test` script | yes |
| package.json has a `build:widgets` script | yes |
| The deploy script uses cf, not wrangler | yes |
| No data kept in the Worker's memory between requests | yes |
| No tool input takes a company or user ID | yes |
| Migrations force row-level security | yes |
| No role is given BYPASSRLS | yes |
| The company is set per transaction with set_config | yes |
| Only a small tenant/data module imports the database driver | yes |
| A cross-tenant test suite is in the step | yes |

**Typecheck, tests and architecture (--run)**

| Check | Result |
| --- | --- |
| `npm run typecheck` passes | **no**: `npm typecheck` exited with code 127. What it said: [WinError 2] The system cannot find the file specified |
| `npm test` passes | **no**: `npm test` exited with code 127. What it said: [WinError 2] The system cannot find the file specified |

**The live server (--live)**

| Check | Result |
| --- | --- |
| The live server refuses a call without sign-in | yes |
| It answers 401 without a token | **no**: it answered HTTP 403, not 401: clients only start sign-in on a 401 |
| The 401 names its resource metadata (WWW-Authenticate) | **no**: no `resource_metadata="…"` in the WWW-Authenticate header, so Claude and ChatGPT can't find where to sign in |
| It refuses a made-up token | yes |
| Tools behind sign-in | not checked: the checker never signs in, so test them yourself in Claude and ChatGPT (your screenshots) |


Seal (lets `stepcheck` confirm this report is unedited): 0f2baa9349af58cc
