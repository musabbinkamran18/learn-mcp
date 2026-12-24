import { Client } from "pg";
import type { AuthEnv } from "./auth.ts";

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
	HYPERDRIVE: Hyperdrive;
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
export async function forTenant<T>(
	env: DbEnv,
	orgId: string,
	fn: (client: Client) => Promise<T>,
): Promise<T> {
	const client = clientFor(env.HYPERDRIVE.connectionString);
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
