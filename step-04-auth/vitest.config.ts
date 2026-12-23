import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vite-plus";

export default defineConfig({
	plugins: [cloudflareTest({ config: true })],
	test: {
		// KV initialization in miniflare can take several seconds on the first
		// request in a test file, so we give each test a generous timeout.
		testTimeout: 30000,
		// Runs in the Worker runtime before each test file — applies the Better
		// Auth D1 schema to miniflare's in-memory D1 so auth routes work in tests.
		setupFiles: ["./test/setup.ts"],
	},
});
