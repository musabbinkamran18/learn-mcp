import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-04",
		compatibilityDate: "2026-12-22",
		entrypoint,
		env: {
			NOTES: { type: "kv" as const, id: "2830825a199246bc9e642787fe025c7d" },
			// D1 database for Better Auth (users, sessions, OAuth clients, orgs).
			// Never store business data here — business rows go in Neon from step 5.
			DB: { type: "d1" as const, id: "78cf9fd1-e094-439f-8fdf-d577f96f8aa2" },
			// Base URL for the OAuth server and sign-in page redirects.
			// Local value from .dev.vars; deployed via: cf workers secrets update BETTER_AUTH_URL
			BETTER_AUTH_URL: { type: "secret" as const },
			// Secret used to sign sessions and JWTs. Local value from .dev.vars;
			// deployed value set via: cf workers secrets update BETTER_AUTH_SECRET
			BETTER_AUTH_SECRET: { type: "secret" as const },
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
