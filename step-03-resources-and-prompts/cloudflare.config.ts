import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
	worker: {
		name: "learn-mcp-step-03",
		compatibilityDate: "2026-12-21",
		entrypoint,
		env: {
			// Replace PLACEHOLDER with the real ID from:
			//   npx cf kv namespaces create --title "learn-mcp-step-03-notes"
			// The placeholder is fine for local dev (npm run dev); deploy needs the real ID.
			NOTES: { type: "kv" as const, id: "4068a5dbfc274c1e8d1e2c33d7c3b3d4" },
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
