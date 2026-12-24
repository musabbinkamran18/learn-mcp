import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			// The Workers-runtime tests here exercise auth and MCP discovery, not the
			// database, but miniflare still needs a local connection string for the
			// Hyperdrive binding to start. This placeholder is never actually
			// connected to; the real database is tested in test/db/*.db.mjs (PGlite).
			miniflare: {
				hyperdrives: {
					HYPERDRIVE: "postgresql://user:password@localhost:5432/db",
				},
			},
		}),
	],
	test: {
		// KV initialization in miniflare can take several seconds on the first
		// request in a test file, so we give each test a generous timeout.
		testTimeout: 30000,
		// Runs in the Worker runtime before each test file — applies the Better
		// Auth D1 schema to miniflare's in-memory D1 so auth routes work in tests.
		setupFiles: ["./test/setup.ts"],
	},
});
