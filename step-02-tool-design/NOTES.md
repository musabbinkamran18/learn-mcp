# Step 02 Notes

Live `/mcp` URL: https://learn-mcp-step-02.musab-odyssey.workers.dev/mcp

## How to run locally

```
cd step-02-tool-design
npm run dev
```

Server starts at `http://localhost:5173/mcp`. Test with the MCP Inspector:

```
npx @modelcontextprotocol/inspector@latest
```

Connect with transport **Streamable HTTP** and URL `http://localhost:5173/mcp`.

## How to test

```
npm test
```

Runs 5 concurrent `create_note` calls (proves no state leaks between requests) and 6 notes CRUD tests (create, get, list, paginate, error on missing ID, delete).

## How to deploy

```
npm run deploy
```

Deploys to `https://learn-mcp-step-02.musab-odyssey.workers.dev`. Add `/mcp` when connecting from Claude or ChatGPT.

## How to typecheck

```
npm run typecheck
```

## KV namespace

Namespace: `learn-mcp-step-02-notes`  
ID: `beb4864ba05b4ef7a6fb4cb9fb75496c`

## Connecting clients

- **Claude:** Settings → Customize → Connectors → add the `/mcp` URL
- **ChatGPT:** Settings → Beta features → Custom MCP servers → add the `/mcp` URL

## Practice answers

Practice: 1 B, 2 A, 3 C, 4 D, 5 A, 6 B, 7 D, 8 A, 9 C, 10 D, 11 A, 12 C, 13 D, 14 C, 15 B

## Reflection

What I learned: tool descriptions are literally prompts — the model reads them to decide what to call, so naming a tool `list_notes` and opening its description with "use this when the user wants to browse" is what makes it get picked correctly, not the code inside it.

What was hard and how I got past it: the KV namespace command syntax — `cf kv namespaces create` rejected the name as an unknown command until I added `--title` as a flag.

What I will learn next on my own: how `destructiveHint` actually shows up in Claude's UI — whether it shows a confirmation dialog or just a warning, and whether ChatGPT handles it differently.
