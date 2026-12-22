# Step 03 Notes

Live `/mcp` URL: https://learn-mcp-step-03.musab-odyssey.workers.dev/mcp

## How to run locally

```
cd step-03-resources-and-prompts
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

Deploys to `https://learn-mcp-step-03.musab-odyssey.workers.dev`. Add `/mcp` when connecting from Claude or ChatGPT.

## How to typecheck

```
npm run typecheck
```

## KV namespace

Namespace: `learn-mcp-step-03-notes`
ID: `4068a5dbfc274c1e8d1e2c33d7c3b3d4`

## Resources and prompts

Each note is exposed as a resource at `note://{id}`. The host app or user attaches it to the conversation — the model does not read resources on its own.

One prompt, `summarize_notes`, with an optional `tag` argument. The user picks it from a slash menu; the server returns a message template and the model does the work.

## Why prompts are rarely used today

A prompt is a template the user picks. A skill (step 10) is loaded by the model when it decides it needs it. Skills work better across clients because the model finds and runs them without the user having to pick from a menu, and client support for the prompts slash menu varies. So most servers today ship reusable procedures as skills and keep prompts only for tasks where the user must consciously start the flow.

## Tool, resource or prompt?

| Feature | Type | Why |
|---|---|---|
| `list_notes` | Tool | Model decides when to list; takes parameters |
| `get_note` | Tool | Model decides which ID to look up |
| `create_note` | Tool | Model decides when to save |
| `delete_note` | Tool | Model decides when to delete |
| `note://{id}` | Resource | Fixed data the user attaches; no model decision needed |
| `summarize_notes` | Prompt | A repeatable task the user starts consciously |

Nothing needs to move. Search (finding notes by keyword) stays a tool because the model must pass the search word at the moment it decides to search.

## Connecting clients

- **Claude:** Settings → Customize → Connectors → add the `/mcp` URL
- **ChatGPT:** Settings → Beta features → Custom MCP servers → add the `/mcp` URL
- **MCP Inspector:** connect with Streamable HTTP transport

## Practice answers

Practice: 1 D, 2 A, 3 B, 4 C, 5 D, 6 A, 7 B, 8 C, 9 D, 10 B, 11 C, 12 B, 13 A, 14 D, 15 A

## Reflection

What I learned: resources and prompts are controlled by different people than tools — the user or the app attaches a resource, the user picks a prompt, but the model calls tools. That separation is why you can't just put everything behind a tool.

What was hard and how I got past it: figuring out that `subscriptions/listen` is not available in the stateless handler by default — the notification infrastructure is wired up correctly with `handler.notify.resourcesChanged()`, but the curl test for it needed the right Accept header and POST format, which took a few tries.

What I will learn next on my own: how Claude Projects surfaces resources in the attach menu, and whether chatgpt.com shows the prompt slash menu when a custom MCP server is connected.
