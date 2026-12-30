import { defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-11",
		compatibilityDate: "2026-12-30",
		entrypoint,
		// The UserState Durable Object (step 11): one instance per signed-in user,
		// holding a draft order and a rate-limit counter in its own SQLite storage.
		// Declaring it here tells Cloudflare the class exists and uses the SQLite
		// backend. A same-Worker Durable Object is reached through `ctx.exports`
		// (see src/index.ts), not a separate env binding, so there is no circular
		// self-reference. The class is defined in src/user-state.ts and re-exported
		// from the entrypoint (src/index.ts).
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
		env: {
			// D1 database for Better Auth (users, sessions, OAuth clients, orgs).
			// Never store business data here — business rows go in Neon.
			// Step 11 gets its OWN D1 database so step 10 stays live while graded.
			DB: { type: "d1" as const, id: "5362fb5a-15a2-4e19-bd81-87571f56239d" },
			// Base URL for the OAuth server and sign-in page redirects.
			// Local value from .dev.vars; deployed via: cf workers secrets update BETTER_AUTH_URL
			BETTER_AUTH_URL: { type: "secret" as const },
			// Secret used to sign sessions and JWTs. Local value from .dev.vars;
			// deployed value set via: cf workers secrets update BETTER_AUTH_SECRET
			BETTER_AUTH_SECRET: { type: "secret" as const },
			// Cloudflare Hyperdrive in front of the Neon branch. Step 11 adds NO Neon
			// migration — the draft order and rate-limit counter live in the UserState
			// Durable Object's own SQLite storage, not in Neon — so (like step 9 reused
			// step-08's branch) it reuses step 10's `step-10` branch and this Hyperdrive
			// config rather than consuming a new branch. The Worker reaches Neon only
			// through this binding and holds no connection string of its own.
			HYPERDRIVE: {
				type: "hyperdrive" as const,
				id: "f25f1c2560014599a3e580514c8af5ca",
			},
			// Workers KV cache for per-company settings. Keys are company-scoped
			// (org:<orgId>:settings) so no company can read another's cached settings.
			// Neon is the source of truth; KV is a read-mostly cache cleared on update.
			SETTINGS: {
				type: "kv" as const,
				id: "7b30c8b1e81e4929a21e93de18a43851",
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
