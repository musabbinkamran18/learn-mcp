import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-02",
		compatibilityDate: "2026-12-21",
		entrypoint,
		env: {
			// Replace beb4864ba05b4ef7a6fb4cb9fb75496c with the real ID from:
			//   cf kv namespaces create learn-mcp-step-02-notes
			// The placeholder is fine for local dev (npm run dev); deploy needs the real ID.
			NOTES: { type: "kv" as const, id: "beb4864ba05b4ef7a6fb4cb9fb75496c" },
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
