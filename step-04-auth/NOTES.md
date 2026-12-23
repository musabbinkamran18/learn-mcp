# Step 04 notes: Adding Authorization with Better Auth and D1

Live server: https://learn-mcp-step-04.musab-odyssey.workers.dev/mcp
Route: On my own / FDE Hackathon
Hours: in class 0 · at home 2.5 · total 2.5
Defence video: <link>

## What I built and how to run it

Step 4 put a real OAuth wall in front of the notes server. Before this, anyone with
the `/mcp` URL could call every tool. Now the server is its own OAuth 2.0 authorization
server, and every `/mcp` request has to carry a valid Bearer token or it gets a 401.

What I added:

- **Better Auth as the OAuth authorization server**, backed by **Cloudflare D1**. D1
  holds auth data only (users, sessions, accounts, OAuth clients, consents, orgs) —
  no business data. The notes still live in KV.
- **Plugins**: `jwt()` so the access token is a signed JWT I can verify without a DB
  round-trip; `mcp()` so the server advertises itself as the OAuth server and serves
  the RFC 9728 protected-resource metadata; `cimd()` for Client ID Metadata Documents
  (the 2026-07-28 spec's way for clients to identify themselves without DCR);
  `organization()` so every user belongs to a company with a role.
- **Auto-provisioning on sign-up**: a `databaseHooks` hook creates a personal company
  for each new user and makes them its `admin`, so there's always an org when the first
  token is issued.
- **Per-request tenant resolution**: after the JWT is verified, I look up the user's
  org and role from D1 **on every request** (not frozen in the token), so a removal or
  demotion takes effect on the very next call.
- **Tenant-scoped KV keys**: every note key is `org:<orgId>:user:<userId>:note:<id>`, so
  notes are isolated per company and per user. No tool takes an org or user id as input.
- **Custom sign-in, sign-up and consent pages** served by the Worker, styled to match
  the brand. The consent page drives the OAuth authorize → consent → token exchange.
- **Tools**: `create_note`, `list_notes` (paginated), `get_note`, `delete_note`
  (destructive, confirmed before deleting), and `list_company_members` (admin-only).

Run it:

```
cd step-04-auth
npm install
npm run dev      # local Worker with cf dev
npm test         # run all tests in the Workers runtime
npm run deploy   # deploy to Cloudflare
```

Auth needs two secrets. Locally they live in `.dev.vars` (git-ignored); deployed they
are set with `cf workers secrets update BETTER_AUTH_URL` and
`cf workers secrets update BETTER_AUTH_SECRET`. `BETTER_AUTH_URL` is the live Worker URL
so the OAuth issuer, redirects and the `/mcp` resource all line up.

## My decisions

- **Fixed the discovery URL in the `WWW-Authenticate` header.** Better Auth's `mcp()`
  plugin appended its basePath (`/api/auth`) to the `resource_metadata` URL in the 401
  challenge, so Claude fetched the wrong URL and said "not a connector Claude supports."
  I intercept the 401 and rewrite the URL to `/.well-known/oauth-protected-resource`.
  There's a regression test for this in `test/notes.test.ts`.
- **Passed the resource explicitly to `requireMcpAuth`.** This was the real blocker:
  the token's audience is `<BETTER_AUTH_URL>/mcp`, but `requireMcpAuth` defaults the
  audience to the base URL (no `/mcp`), so it rejected *every* valid token with a 401.
  I pass `{ resource: \`${env.BETTER_AUTH_URL}/mcp\` }` so the audience matches.
- **Built my own `/consent` page.** It POSTs `{ accept, oauth_query }` to
  `/api/auth/oauth2/consent` and follows the redirect URL that endpoint returns, with
  `Accept: application/json` so Better Auth answers with JSON instead of a raw 302 that
  the browser would otherwise follow to an HTML page.
- **Re-create the auth instance when `BETTER_AUTH_URL` changes.** The auth object is a
  lazy per-isolate singleton; I track the URL and rebuild it if the secret changed, so a
  secret update doesn't leave a stale `localhost` issuer behind.
- **Declared `BETTER_AUTH_URL` as a secret, not a text binding**, to avoid a deploy
  conflict with the secret already set on the Worker.
- **`Cache-Control: no-store` on the auth pages**, after another device served a stale
  cached sign-in page whose old form submitted to the wrong endpoint.
- **Kept notes in KV and auth in D1**, following the stack: KV for small, read-mostly
  data that can be up to a minute stale; D1 for auth only; business data moves to Neon
  from step 5.

## Tenant isolation (how I checked it)

The company and user come only from the verified token — there is no "switch company"
tool and nothing takes an id as input. Every KV key starts with `org:<orgId>:user:<userId>`.
I checked it live: I connected a second account on another device, created notes in both,
and each account saw only its own notes. I also confirmed in the dashboard/CLI that the
stored key carried the right `org` and `user` ids, and that the user had exactly one
membership row, so the org resolves the same way on every request.

## Practice

Practice: 1 _, 2 _, 3 _, 4 _, 5 _, 6 _, 7 _, 8 _, 9 _, 10 _, 11 _, 12 _, 13 _, 14 _, 15 _

## Reflection

- **What I learned:** how authentication on a *remote* MCP server actually works end to
  end — the 401 with a `WWW-Authenticate` challenge, the RFC 9728 protected-resource
  metadata, OAuth authorize → consent → token, and the Bearer JWT the client then sends
  on every call. The thing that finally made it click was that the token's **audience has
  to match the resource** the server protects; one missing `/mcp` rejected every request.
  I also learned why the stack splits stores: auth in D1, notes in KV, and that **KV is
  eventually consistent** — a note I just wrote won't show up in a `list` for up to a
  minute.
- **What was hard, and how I got past it:** connecting the server to Claude was a long
  chain of failures — "not supported", an infinite consent loop, HTML where JSON was
  expected, and finally a 401 on every authenticated call. I got past it by not guessing:
  I read the Better Auth source in `node_modules` to find the exact consent endpoint and
  how `requireMcpAuth` derives the audience, I tailed the live Worker logs with
  `cf observability tail` and parsed them to see each request's status, and I inspected
  KV and D1 directly with the CLI to prove the note was really stored (so the empty list
  was KV lag, not a bug). Reading logs and source beat trial and error every time.
- **What I will learn next on my own:** moving the business data to Neon with row-level
  security (steps 5–6) so isolation is enforced in the database, not just in my key names,
  and tightening who is allowed to sign up instead of letting anyone with the URL create
  an account.
