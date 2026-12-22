# Checker report: step check of step-03-resources-and-prompts

Made by the work-checker skill (scripts/check.py). No AI: the same files always give the same report. Saved unedited; to change it, run the check again.

**Read:** `step-03-resources-and-prompts\README.md` (its Submission checklist); the files in `step-03-resources-and-prompts`; git (tracked files, tags, changes); `npm run typecheck`, `npm test` and the architecture check; the live /mcp URL, called without signing in

## Exceptions to look into (7)

- [ ] Files the step asks for: `NOTES.md` is missing
- [ ] Files the step asks for: `chatgpt.png` is missing
- [ ] NOTES.md: NOTES.md is missing
- [ ] Git: no package-lock.json committed: pin versions
- [ ] Typecheck, tests and architecture (--run): `npm typecheck` exited with code 127. What it said: [WinError 2] The system cannot find the file specified
- [ ] Typecheck, tests and architecture (--run): `npm test` exited with code 127. What it said: [WinError 2] The system cannot find the file specified
- [ ] The live server (--live): no https://…/mcp URL in the first lines of NOTES.md, so the live server wasn't called

## What the code checked

**Files the step asks for**

| Check | Result |
| --- | --- |
| `package.json` | yes |
| `cloudflare.config.ts` | yes |
| `tsconfig.json` | yes |
| `NOTES.md` | **no**: `NOTES.md` is missing |
| `claude.png` | yes |
| `chatgpt.png` | **no**: `chatgpt.png` is missing |

**NOTES.md**

| Check | Result |
| --- | --- |
| NOTES.md is in the step | **no**: NOTES.md is missing |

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
| Tag step-03-done | not checked: not tagged yet: tag the commit in GitHub Desktop once the step is finished |
| Everything is committed | not checked: 10 changed or new file(s) not committed yet (review them in GitHub Desktop) |

**Secrets**

| Check | Result |
| --- | --- |
| No key, token, password or connection string in the step's files | yes |

**The bootcamp's stack and tenancy rules (AGENTS.md)**

| Check | Result |
| --- | --- |
| No wrangler config: the step is configured in cloudflare.config.ts | yes |
| No wrangler dependency | yes |
| compatibilityDate is set in cloudflare.config.ts | yes |
| No nodejs_compat flag (on by default from 2026-08-04) | yes |
| The Worker is named learn-mcp-step-03 | yes |
| No earlier step's name left in the config | yes |
| MCP SDK v2 (@modelcontextprotocol/server), not v1 | yes |
| No deprecated McpAgent class | yes |
| The server uses createMcpHandler | yes |
| Zod 4 is a dependency | yes |
| Input schemas are wrapped in z.object(...) | yes |
| package.json has a `dev` script | yes |
| package.json has a `deploy` script | yes |
| package.json has a `typecheck` script | yes |
| The deploy script uses cf, not wrangler | yes |
| No data kept in the Worker's memory between requests | yes |

**Typecheck, tests and architecture (--run)**

| Check | Result |
| --- | --- |
| `npm run typecheck` passes | **no**: `npm typecheck` exited with code 127. What it said: [WinError 2] The system cannot find the file specified |
| `npm test` passes | **no**: `npm test` exited with code 127. What it said: [WinError 2] The system cannot find the file specified |

**The live server (--live)**

| Check | Result |
| --- | --- |
| A live /mcp URL to call | **no**: no https://…/mcp URL in the first lines of NOTES.md, so the live server wasn't called |


Seal (lets `stepcheck` confirm this report is unedited): be3ba34a6fd827a3
