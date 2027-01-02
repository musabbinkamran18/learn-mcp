import { defineConfig, exports, bindings, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Queue names for the bulk order import (step 12). The step number keeps a later
// step, which copies this config, from taking this step's messages: a queue has
// exactly ONE consumer Worker, so a shared name would send this step's messages
// to the wrong Worker and break the later step's deploy.
const IMPORT_QUEUE = "learn-mcp-step-12-order-imports";
const IMPORT_DLQ = "learn-mcp-step-12-order-imports-dlq";

export default defineConfig({
	worker: {
		name: "learn-mcp-step-12",
		compatibilityDate: "2026-12-31",
		entrypoint,
		// The UserState Durable Object (step 11): one instance per signed-in user,
		// holding a draft order and a rate-limit counter in its own SQLite storage.
		// A same-Worker Durable Object is reached through `ctx.exports` (see
		// src/index.ts), not a separate env binding, so there is no circular
		// self-reference. Defined in src/user-state.ts, re-exported from the entrypoint.
		exports: {
			UserState: exports.durableObject({ storage: "sqlite" }),
		},
		// Event triggers (step 12). The queue consumer invokes this Worker's queue()
		// handler when import messages arrive. The dead-letter queue has its own
		// consumer (the same handler) so messages that run out of retries are marked
		// failed instead of waiting four days to be deleted. The workers.dev route
		// that serves /mcp is unaffected by these triggers.
		triggers: [
			triggers.queue({
				name: IMPORT_QUEUE,
				// Messages that fail all retries go here instead of being lost.
				deadLetterQueue: IMPORT_DLQ,
				// Up to 10 messages per batch, or 5 seconds — whichever comes first —
				// so the consumer makes few database round trips but never waits long.
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				// Retry a failed message a few times (delivery is at-least-once and our
				// writes are idempotent, so a retry is safe), then send it to the DLQ.
				maxRetries: 3,
				// One consumer at a time: imports run in the background and don't need
				// many parallel writers, and serializing them keeps per-company order-id
				// allocation (MAX+1) correct and is gentle on Neon (book lesson 19.17).
				maxConcurrency: 1,
			}),
			triggers.queue({
				name: IMPORT_DLQ,
				maxBatchSize: 10,
				maxBatchTimeout: 5,
				// A DLQ message has already exhausted its retries; try once here.
				maxRetries: 1,
			}),
		],
		env: {
			// D1 database for Better Auth (users, sessions, OAuth clients, orgs).
			// Never store business data here — business rows go in Neon.
			// Step 12 gets its OWN D1 database so step 11 stays live while graded.
			DB: { type: "d1" as const, id: "43ed0851-9a04-4d65-b48a-912bd98e6b49" },
			// Base URL for the OAuth server and sign-in page redirects.
			// Local value from .dev.vars; deployed via: cf workers secrets update BETTER_AUTH_URL
			BETTER_AUTH_URL: { type: "secret" as const },
			// Secret used to sign sessions and JWTs. Local value from .dev.vars;
			// deployed value set via: cf workers secrets update BETTER_AUTH_SECRET
			BETTER_AUTH_SECRET: { type: "secret" as const },
			// Cloudflare Hyperdrive in front of the Neon branch. Step 12 ADDS a Neon
			// migration (the imports and import_rows tables), so unlike step 11 it
			// cannot reuse step 10's branch: it gets its own `step-12` branch (created
			// from the step-10 branch) and its own Hyperdrive config. The Worker reaches
			// Neon only through this binding and holds no connection string of its own.
			HYPERDRIVE: {
				type: "hyperdrive" as const,
				id: "059804a99f114561a7ca0928965658ae",
			},
			// Workers KV cache for per-company settings. Keys are company-scoped
			// (org:<orgId>:settings) so no company can read another's cached settings.
			// Step 12 gets its OWN KV namespace.
			SETTINGS: {
				type: "kv" as const,
				id: "0326aaa21e1f48979603ca3bf17e6b04",
			},
			// Workers AI: embeds a search question with the SAME model (bge-m3) that
			// embedded the stored passages (step 8). A binding needs no API token. In
			// tests the deterministic test embedder is used instead (EMBEDDER=test).
			AI: { type: "ai" as const },
			// The order-imports queue, bound as a PRODUCER so bulk_import_orders can
			// send messages. The consumer side is the triggers.queue above. Typed in
			// src/index.ts as Queue<ImportMessage>.
			ORDER_IMPORTS: bindings.queue({ name: IMPORT_QUEUE }),
		},
		observability: {
			enabled: true,
			logs: { enabled: true },
			traces: { enabled: true, headSamplingRate: 0.05 },
			issues: { enabled: true },
		},
	},
});
