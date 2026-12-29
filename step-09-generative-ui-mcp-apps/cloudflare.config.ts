import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-09",
		compatibilityDate: "2026-12-29",
		entrypoint,
		env: {
			// D1 database for Better Auth (users, sessions, OAuth clients, orgs).
			// Never store business data here — business rows go in Neon.
			// Step 9 gets its OWN D1 database so step 8 stays live while graded.
			DB: { type: "d1" as const, id: "09293c96-df4c-4032-9973-1532de2ad991" },
			// Base URL for the OAuth server and sign-in page redirects.
			// Local value from .dev.vars; deployed via: cf workers secrets update BETTER_AUTH_URL
			BETTER_AUTH_URL: { type: "secret" as const },
			// Secret used to sign sessions and JWTs. Local value from .dev.vars;
			// deployed value set via: cf workers secrets update BETTER_AUTH_SECRET
			BETTER_AUTH_SECRET: { type: "secret" as const },
			// Cloudflare Hyperdrive in front of the Neon branch. Step 9 is UI only
			// and adds NO migrations, so it REUSES the step-08 Neon branch and the
			// step-08 Hyperdrive config instead of standing up its own — the data and
			// schema are unchanged. The Worker reaches Neon only through this binding
			// and holds no connection string of its own.
			HYPERDRIVE: {
				type: "hyperdrive" as const,
				id: "b236176bdf2146f9bed156b43ed0eccc",
			},
			// Workers KV cache for per-company settings. Keys are company-scoped
			// (org:<orgId>:settings) so no company can read another's cached settings.
			// Neon is the source of truth; KV is a read-mostly cache cleared on update.
			SETTINGS: {
				type: "kv" as const,
				id: "1f1ca7471255420eb87451a6aa841356",
			},
			// Workers AI (step 9): the Worker embeds a search question with the SAME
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
