import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-07",
		compatibilityDate: "2026-12-26",
		entrypoint,
		env: {
			// D1 database for Better Auth (users, sessions, OAuth clients, orgs).
			// Never store business data here — business rows go in Neon.
			DB: { type: "d1" as const, id: "866b1fad-6fae-4239-9174-c64fe75692ca" },
			// Base URL for the OAuth server and sign-in page redirects.
			// Local value from .dev.vars; deployed via: cf workers secrets update BETTER_AUTH_URL
			BETTER_AUTH_URL: { type: "secret" as const },
			// Secret used to sign sessions and JWTs. Local value from .dev.vars;
			// deployed value set via: cf workers secrets update BETTER_AUTH_SECRET
			BETTER_AUTH_SECRET: { type: "secret" as const },
			// Cloudflare Hyperdrive in front of the Neon PRODUCTION branch (step-07).
			// The Worker reaches Neon only through this binding and holds no
			// connection string of its own. `id` comes from `cf hyperdrive create`
			// (you run it in your own terminal; see NOTES.md). `remote: true` makes
			// `cf dev` use the real Hyperdrive too — cf 1.2's typed config has no
			// localConnectionString key, so there is no separate local DB hop.
			HYPERDRIVE: {
				type: "hyperdrive" as const,
				id: "0b42e69f3c064c6f96c5ed90a8d6aa86",
			},
			// Workers KV cache for per-company settings. Keys are company-scoped
			// (org:<orgId>:settings) so no company can read another's cached settings.
			// Neon is the source of truth; KV is a read-mostly cache cleared on update.
			SETTINGS: {
				type: "kv" as const,
				id: "f21d6d805dd04dd48c14088994c9775a",
			},
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
