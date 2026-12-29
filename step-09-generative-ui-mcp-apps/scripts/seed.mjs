#!/usr/bin/env node
// Copies the 'demo-company' sample data into a real company so a signed-in
// account sees real numbers in Claude/ChatGPT.
//
// Usage:  node scripts/seed.mjs <target_org_id>
// where <target_org_id> is your company's id (the organizationId in D1 that the
// server resolves from your login). The same row ids are reused under the new
// org_id, which is fine because every key starts with org_id.
//
// ROW-LEVEL SECURITY (step 6): the business tables now FORCE row-level security,
// which applies even to the table owner this script connects as. A single
// INSERT ... SELECT can't cross companies, because it would need the tenant set
// to 'demo-company' to read and to the target to write at the same time. So we
// do it in two transactions: read the demo rows with the tenant set to
// demo-company, then write them with the tenant set to the target (book lesson
// 19.9). Setting the tenant is harmless even if the owner role can bypass RLS.
//
// Idempotent: ON CONFLICT DO NOTHING, so running it twice changes nothing.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const scriptDir = dirname(fileURLToPath(import.meta.url));

function loadDatabaseUrl() {
	if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
	try {
		const devVars = readFileSync(join(scriptDir, "..", ".dev.vars"), "utf8");
		for (const line of devVars.split(/\r?\n/)) {
			const m = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
			if (m) return m[1].replace(/^["']|["']$/g, "");
		}
	} catch {
		// fall through
	}
	return undefined;
}

const targetOrg = process.argv[2];
if (!targetOrg) {
	console.error("Usage: node scripts/seed.mjs <target_org_id>");
	process.exit(1);
}
if (targetOrg === "demo-company") {
	console.error("Refusing to copy demo-company onto itself.");
	process.exit(1);
}

const connectionString = loadDatabaseUrl();
if (!connectionString) {
	console.error("DATABASE_URL is not set (env or .dev.vars).");
	process.exit(1);
}

// Tables in foreign-key order, with the columns to copy (org_id is set per row).
const TABLES = [
	["categories", ["category_id", "name"]],
	["products", ["product_id", "name", "category_id", "list_price", "description"]],
	["customers", ["customer_id", "name", "email", "city"]],
	["orders", ["order_id", "customer_id", "order_date"]],
	["order_items", ["order_id", "product_id", "quantity", "unit_price"]],
];

const client = new pg.Client({ connectionString, ssl: true });
client.on("error", (err) => console.error("pg error:", err.message));

await client.connect();
try {
	// Phase 1 — read the demo company's rows into memory.
	const data = {};
	await client.query("BEGIN");
	await client.query("SELECT set_config('app.tenant_id', 'demo-company', true)");
	for (const [table, cols] of TABLES) {
		const res = await client.query(`SELECT ${cols.join(", ")} FROM ${table}`);
		data[table] = res.rows;
	}
	await client.query("COMMIT");

	// Phase 2 — write them under the target company.
	await client.query("BEGIN");
	await client.query("SELECT set_config('app.tenant_id', $1, true)", [targetOrg]);
	for (const [table, cols] of TABLES) {
		const rows = data[table];
		let inserted = 0;
		for (const row of rows) {
			// Placeholders: $1 = org_id (target), $2.. = the copied columns.
			const placeholders = cols.map((_, i) => `$${i + 2}`).join(", ");
			const values = [targetOrg, ...cols.map((c) => row[c])];
			const res = await client.query(
				`INSERT INTO ${table} (org_id, ${cols.join(", ")}) VALUES ($1, ${placeholders}) ON CONFLICT DO NOTHING`,
				values,
			);
			inserted += res.rowCount ?? 0;
		}
		console.log(`  ${table}: +${inserted} rows`);
	}
	await client.query("COMMIT");
	console.log(`Seeded demo data into org '${targetOrg}'.`);
} catch (err) {
	await client.query("ROLLBACK").catch(() => {});
	console.error("Seed failed, rolled back:", err.message);
	process.exitCode = 1;
} finally {
	await client.end();
}
