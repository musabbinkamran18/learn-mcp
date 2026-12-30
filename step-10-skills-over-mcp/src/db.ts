import { Client } from "pg";
import type { AuthEnv } from "./auth.ts";
import type { TenantContext } from "./tenant.ts";

// The Worker's business database is Neon Postgres, reached through Cloudflare
// Hyperdrive, which pools connections so many short tool calls don't each open a
// fresh Postgres connection (and exhaust Neon's limit) — book lesson 19.17.
//
// env.HYPERDRIVE.connectionString is:
//   - in production: Hyperdrive's internal pooled endpoint. Hyperdrive terminates
//     TLS to Neon itself, so the Worker -> Hyperdrive hop uses no SSL.
//   - in local dev (cf dev): the direct Neon string from localConnectionString in
//     cloudflare.config.ts, which Neon requires over TLS.
// We decide SSL from the connection string so the same code works both ways.
export interface DbEnv extends AuthEnv {
	// The shared-tier database: every small distributor, kept apart by row-level
	// security. Named "HYPERDRIVE" to match the default binding in the tenant
	// registry.
	HYPERDRIVE: Hyperdrive;
	// One dedicated enterprise company's own database, behind its own Hyperdrive
	// config. Optional: present only once the enterprise tier is provisioned
	// (step 7 instruction 4). The tenant router selects it for companies whose
	// registry row names this binding.
	HYPERDRIVE_ENTERPRISE?: Hyperdrive;
	// KV cache for per-company settings, keyed with tenantKey(ctx, "settings").
	SETTINGS: KVNamespace;
	// Workers AI, used to embed a search question with the same model (bge-m3) that
	// embedded the stored passages (step 8). A binding needs no API token.
	AI: Ai;
	// Selects the embedder: "test" uses the deterministic offline test embedder so
	// unit tests and CI need no network; unset (production) uses the real model.
	EMBEDDER?: string;
}

function clientFor(connectionString: string): Client {
	// Neon direct (local dev) carries sslmode=require; Hyperdrive's pooled string
	// does not. Setting ssl explicitly from that tells pg which hop it is on.
	const needsSsl = /sslmode=(require|verify-ca|verify-full)/.test(connectionString);
	const client = new Client({
		connectionString,
		ssl: needsSsl ? { rejectUnauthorized: true } : false,
	});
	// Log a dropped connection instead of letting it surface as an unhandled
	// rejection that would crash the whole request (README instruction 3).
	client.on("error", (err) => {
		console.error("pg client error:", err.message);
	});
	return client;
}

// Run one tool call's queries as the signed-in company, inside a transaction.
//
// set_config('app.tenant_id', $1, true) sets the company for THIS transaction
// only (the `true` = local), so a pooled Hyperdrive connection never carries one
// company's id into the next request (book lesson 19.9). Every row-level-security
// policy compares org_id with current_setting('app.tenant_id', true), so the
// database itself filters to this company — the tool's own WHERE org_id = $1 is a
// second guard, not the only one.
//
// The company comes ONLY from the verified token (auth.orgId), never from tool
// input. On any error we roll back and rethrow; the connection is always closed.
async function runOn<T>(
	connectionString: string,
	orgId: string,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	const client = clientFor(connectionString);
	await client.connect();
	try {
		await client.query("BEGIN");
		await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
		const result = await fn(client);
		await client.query("COMMIT");
		return result;
	} catch (err) {
		try {
			await client.query("ROLLBACK");
		} catch {
			// the connection may already be gone; the original error is what matters
		}
		throw err;
	} finally {
		await client.end();
	}
}

export async function forTenant<T>(
	env: DbEnv,
	orgId: string,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	return runOn(env.HYPERDRIVE.connectionString, orgId, fn);
}

// The tenant router: run a tool's queries against the RIGHT database for this
// company, with the company set for the transaction. The isolation tier lives in
// the tenant registry (D1), resolved into ctx.hyperdriveBinding once per request;
// this is the one place that turns it into a connection. A shared-tier company
// runs on the shared database behind row-level security; an enterprise company
// runs the SAME queries on its own database. Tools call this and never see the
// tier, so no tool can route a company to the wrong database (book lesson 19.11).
export async function forTenantCtx<T>(
	env: DbEnv,
	ctx: TenantContext,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	return runOn(hyperdriveFor(env, ctx).connectionString, ctx.orgId, fn);
}

// Pick the Hyperdrive binding named by the company's registry row. Shared-tier
// companies use the shared binding; an enterprise company uses its own. The name
// comes from the verified tenant context, never from tool input.
function hyperdriveFor(env: DbEnv, ctx: TenantContext): Hyperdrive {
	if (ctx.hyperdriveBinding === "HYPERDRIVE_ENTERPRISE") {
		const hd = env.HYPERDRIVE_ENTERPRISE;
		if (!hd) {
			throw new Error(
				`Enterprise company ${ctx.orgId} is routed to HYPERDRIVE_ENTERPRISE, but that binding is not configured. Provision the dedicated database and add the binding (step 7 instruction 4).`,
			);
		}
		return hd;
	}
	return env.HYPERDRIVE;
}
