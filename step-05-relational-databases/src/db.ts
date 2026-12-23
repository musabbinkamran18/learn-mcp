import { Client } from "pg";
import type { AuthEnv } from "./auth.ts";

// The Worker's business database is Neon Postgres, reached with node-postgres (pg).
// In step 5 we connect directly with the DATABASE_URL secret. Step 6 puts
// Cloudflare Hyperdrive in front for connection pooling — the pg driver and this
// helper stay the same, only the connection string changes.
export interface DbEnv extends AuthEnv {
	DATABASE_URL: string;
}

// Open a fresh client for one request's work, then close it with client.end().
// Neon requires TLS, so ssl is on. We attach an "error" listener so a dropped
// connection is logged instead of surfacing as an unhandled rejection that would
// crash the whole request (README instruction 3).
export async function makeClient(env: DbEnv): Promise<Client> {
	const client = new Client({
		connectionString: env.DATABASE_URL,
		ssl: true,
	});
	client.on("error", (err) => {
		console.error("pg client error:", err.message);
	});
	await client.connect();
	return client;
}
