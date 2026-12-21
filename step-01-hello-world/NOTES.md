# Step 01 Notes

Live `/mcp` URL: https://learn-mcp-step-01.musab-odyssey.workers.dev/mcp

## How to run locally

```
cd step-01-hello-world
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

Runs 20 concurrent `greet` calls and checks each response has the right name, proving the server keeps no state between requests.

## How to deploy

```
npm run deploy
```

Deploys to `https://learn-mcp-step-01.musab-odyssey.workers.dev`. Add `/mcp` to that URL when connecting from Claude or ChatGPT.

## How to typecheck

```
npm run typecheck
```

Runs `cf workers types` to regenerate `.cloudflare/types`, then `tsc` to check types.

## Connecting clients

- **Claude:** Settings → Customize → Connectors → add the `/mcp` URL once; works across claude.ai, Claude Desktop and mobile.
- **ChatGPT:** Settings → Beta features → Custom MCP servers → add the `/mcp` URL.

## Practice answers

Practice: 1 B, 2 D, 3 A, 4 C, 5 A, 6 C, 7 B, 8 D, 9 B, 10 C, 11 D, 12 C, 13 A, 14 A, 15 D

## Reflection

What I learned: how a stateless remote MCP server works — the handler lives at module level but a fresh McpServer is created per request so no state leaks between concurrent calls. The 2026-07-28 spec removes sessions entirely, so any Worker copy can answer any request.

What was hard: figuring out the right folder and npm scripts since `cf` is a local devDependency, not global. Also that the dev server was already running in the background from Claude Code, which blocked a second `npm run dev`.

What I will learn next on my own: how tool descriptions affect which tool the model picks — I want to experiment with vaguer descriptions and see when `greet` and `get_time` get confused.
