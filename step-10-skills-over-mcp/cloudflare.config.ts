import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-10",
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			// D1 database for Better Auth (users, sessions, OAuth clients, orgs).
			// Never store business data here — business rows go in Neon.
			// Step 10 gets its OWN D1 database so step 9 stays live while graded.
			DB: { type: "d1" as const, id: "4e001892-1fcc-40bf-b15c-0f38fb05accc" },
			// Base URL for the OAuth server and sign-in page redirects.
			// Local value from .dev.vars; deployed via: cf workers secrets update BETTER_AUTH_URL
			BETTER_AUTH_URL: { type: "secret" as const },
			// Secret used to sign sessions and JWTs. Local value from .dev.vars;
			// deployed value set via: cf workers secrets update BETTER_AUTH_SECRET
			BETTER_AUTH_SECRET: { type: "secret" as const },
			// Cloudflare Hyperdrive in front of this step's OWN Neon branch (step-10).
			// Step 10 adds a migration (the company-playbook settings), so it gets its
			// own branch from step-09's, applied there, and its own Hyperdrive config —
			// a later migration can never touch an earlier step's graded data. The
			// Worker reaches Neon only through this binding and holds no connection
			// string of its own.
			HYPERDRIVE: {
				type: "hyperdrive" as const,
				id: "f25f1c2560014599a3e580514c8af5ca",
			},
			// Workers KV cache for per-company settings. Keys are company-scoped
			// (org:<orgId>:settings) so no company can read another's cached settings.
			// Neon is the source of truth; KV is a read-mostly cache cleared on update.
			SETTINGS: {
				type: "kv" as const,
				id: "e771c991ca1442a793f7157bb67216a7",
			},
			// Workers AI: the Worker embeds a search question with the SAME model that
			// embedded the stored passages (bge-m3, 1,024 dimensions), so the numbers
			// are comparable. A binding needs no API token. In tests the deterministic
			// test embedder is used instead (EMBEDDER=test), so unit tests need no
			// network and this binding is never called.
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
