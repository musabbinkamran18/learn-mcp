// Runs before every test file in the Worker runtime (miniflare).
// 1. Applies the Better Auth D1 schema (miniflare starts with an empty DB).
// 2. Warms up the Worker with one dummy request so the oauth-provider can seed
//    its oauthResource row; without this the first real test hits a 30-second
//    seeding delay and times out.
import { exports, env } from "cloudflare:workers";
import { beforeAll } from "vite-plus/test";
import migrations from "../migrations/0001_better_auth.sql?raw";

const db = (env as Record<string, unknown>).DB as D1Database;

beforeAll(async () => {
	await db.exec(migrations);
	// The tenant registry (step 7, migration 0002). Inlined as a single statement
	// so miniflare's D1 exec applies it cleanly in tests.
	await db.exec(
		"CREATE TABLE IF NOT EXISTS tenant (orgId text PRIMARY KEY, tier text NOT NULL DEFAULT 'shared', hyperdriveBinding text NOT NULL DEFAULT 'HYPERDRIVE', createdAt text NOT NULL DEFAULT (datetime('now')));",
	);
	// Trigger oauth-provider init so it seeds the oauthResource row now, not
	// on the first test request. We ignore the 401 response — it's expected.
	await (exports as { default: { fetch: typeof fetch } }).default.fetch(
		new Request("https://worker.test/.well-known/oauth-protected-resource"),
	);
	// Generous: this warm-up fetch cold-loads the whole Worker module graph in
	// miniflare (including the inlined MCP App widget bundles), which can run past a
	// minute on a cold or loaded machine. The default hook timeout is ignored by the
	// Cloudflare test pool, so it is set explicitly here.
}, 180000);
