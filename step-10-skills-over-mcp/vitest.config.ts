import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [
		cloudflareTest({
			config: true,
			// Keep tests offline and login-free: never reach for a real Cloudflare
			// binding (the AI binding would otherwise need a login). The AI binding is
			// never called in tests anyway, because EMBEDDER=test selects the
			// deterministic test embedder (src/embeddings.ts).
			remoteBindings: false,
			// The Workers-runtime tests here exercise auth and MCP discovery, not the
			// database, but miniflare still needs a local connection string for the
			// Hyperdrive binding to start. This placeholder is never actually
			// connected to; the real database is tested in test/db/*.db.mjs (PGlite).
			miniflare: {
				hyperdrives: {
					HYPERDRIVE: "postgresql://user:password@localhost:5432/db",
				},
				bindings: {
					EMBEDDER: "test",
				},
			},
		}),
	],
	test: {
		// KV initialization in miniflare can take several seconds on the first
		// request in a test file, so we give each test a generous timeout.
		testTimeout: 30000,
		// The setup hook below applies the Better Auth D1 schema in the Worker
		// runtime; on a cold or loaded machine that exec can run past the 60s hook
		// default (each test file spins up its own miniflare D1 in parallel), so give
		// hooks the same generous headroom as tests.
		hookTimeout: 120000,
		// Runs in the Worker runtime before each test file — applies the Better
		// Auth D1 schema to miniflare's in-memory D1 so auth routes work in tests.
		setupFiles: ["./test/setup.ts"],
	},
});
