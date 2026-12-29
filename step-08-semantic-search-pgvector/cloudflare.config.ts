import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-08",
		compatibilityDate: "2026-12-28",
		entrypoint,
		env: {
			// D1 database for Better Auth (users, sessions, OAuth clients, orgs).
			// Never store business data here — business rows go in Neon.
			// Step 8 gets its OWN D1 database so step 7 stays live while graded.
			DB: { type: "d1" as const, id: "26104088-3cf1-4d17-a6e0-f882fab56ebb" },
			// Base URL for the OAuth server and sign-in page redirects.
			// Local value from .dev.vars; deployed via: cf workers secrets update BETTER_AUTH_URL
			BETTER_AUTH_URL: { type: "secret" as const },
			// Secret used to sign sessions and JWTs. Local value from .dev.vars;
			// deployed value set via: cf workers secrets update BETTER_AUTH_SECRET
			BETTER_AUTH_SECRET: { type: "secret" as const },
			// Cloudflare Hyperdrive in front of the Neon PRODUCTION branch (step-08).
			// The Worker reaches Neon only through this binding and holds no
			// connection string of its own. `id` comes from `cf hyperdrive create`
			// (you run it in your own terminal; see NOTES.md). `remote: true` makes
			// `cf dev` use the real Hyperdrive too — cf 1.2's typed config has no
			// localConnectionString key, so there is no separate local DB hop.
			HYPERDRIVE: {
				type: "hyperdrive" as const,
				id: "b236176bdf2146f9bed156b43ed0eccc",
			},
			// Workers KV cache for per-company settings. Keys are company-scoped
			// (org:<orgId>:settings) so no company can read another's cached settings.
			// Neon is the source of truth; KV is a read-mostly cache cleared on update.
			SETTINGS: {
				type: "kv" as const,
				id: "0677b11b623b4d1f832b8964bd3c01a8",
			},
			// Workers AI (step 8): the Worker embeds a search question with the SAME
			// model that embedded the stored passages (bge-m3, 1,024 dimensions), so
			// the numbers are comparable. A binding needs no API token. In tests the
			// deterministic test embedder is used instead (EMBEDDER=test), so unit
			// tests need no network and this binding is never called.
			AI: { type: "ai" as const },
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
