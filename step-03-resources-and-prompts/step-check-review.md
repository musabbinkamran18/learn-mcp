# Claude's review: leads to check yourself — step-03-resources-and-prompts

## Submission checklist, item by item

| Checklist item | Evidence |
|---|---|
| Fork synced with bootcamp repo | Not checked here — do this in GitHub Desktop |
| Code in `step-03-resources-and-prompts/` | Yes — all files present |
| No secrets committed | Code check: passed |
| Server deployed, `/mcp` URL works | Deployed (confirmed in session). Not re-checked here because NOTES.md is missing |
| Works in claude.ai or Claude Desktop | `claude.png` exists. Screenshot shows tools working but not resources/prompt specifically |
| Works in ChatGPT | `chatgpt.png` missing |
| Screenshots as `claude.png` and `chatgpt.png` | `claude.png` present, `chatgpt.png` missing |
| NOTES.md starts with live `/mcp` URL | NOTES.md missing entirely |
| Reflection in NOTES.md | NOTES.md missing |
| Tagged `step-03-done` and pushed | Not yet |
| Submitted through form | Not checked here |

## Leads to check yourself

**1. NOTES.md is missing (blocker)**
The file doesn't exist at all. It must start with the live `/mcp` URL and end with the three-line reflection. The code checker couldn't verify the live server because of this.

**2. `chatgpt.png` is missing (blocker)**
The checklist requires both `claude.png` and `chatgpt.png`. The README allows MCP Inspector screenshots as a fallback: "or the MCP Inspector" is explicitly named as an acceptable alternative if ChatGPT doesn't show resources or prompts.

**3. `claude.png` shows tools, not resources**
The existing screenshot shows `create_note` being called successfully. The checklist asks for a screenshot "showing a note attached as a resource and a prompt being run". A screenshot of the Resources tab in MCP Inspector, or of a prompt being used, would better satisfy this item.

**4. `package-lock.json` not committed**
The file exists (npm install ran) but hasn't been staged yet. Stage it in GitHub Desktop before committing.

**5. Typecheck and tests (tool limitation)**
The code checker couldn't run `npm` from Bash on Windows. In this session we confirmed both pass in PowerShell: typecheck output `{}` with exit 0, and 7/7 tests passed. No action needed beyond what was already done.

## Ready to commit?

**Not yet.** Two blockers: `NOTES.md` is missing and `chatgpt.png` is missing. Fix those first, then stage `package-lock.json`, commit, tag `step-03-done` and push.
