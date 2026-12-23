#!/usr/bin/env node
// Copies the 'demo-company' sample data into a real company so a signed-in
// account sees real numbers in Claude/ChatGPT.
//
// Usage:  node scripts/seed.mjs <target_org_id>
// where <target_org_id> is your company's id (the organizationId in D1 that the
// server resolves from your login). The same row ids are reused under the new
// org_id, which is fine because every key starts with org_id.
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

// Copy in foreign-key order so every referenced row exists first.
const steps = [
	["categories", "INSERT INTO categories (org_id, category_id, name) SELECT $1, category_id, name FROM categories WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING"],
	["products", "INSERT INTO products (org_id, product_id, name, category_id, list_price) SELECT $1, product_id, name, category_id, list_price FROM products WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING"],
	["customers", "INSERT INTO customers (org_id, customer_id, name, email, city) SELECT $1, customer_id, name, email, city FROM customers WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING"],
	["orders", "INSERT INTO orders (org_id, order_id, customer_id, order_date) SELECT $1, order_id, customer_id, order_date FROM orders WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING"],
	["order_items", "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $1, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING"],
];

const client = new pg.Client({ connectionString, ssl: true });
client.on("error", (err) => console.error("pg error:", err.message));

await client.connect();
try {
	await client.query("BEGIN");
	for (const [table, sql] of steps) {
		const res = await client.query(sql, [targetOrg]);
		console.log(`  ${table}: +${res.rowCount} rows`);
	}
	await client.query("COMMIT");
	console.log(`Seeded demo data into org '${targetOrg}'.`);
} catch (err) {
	await client.query("ROLLBACK");
	console.error("Seed failed, rolled back:", err.message);
	process.exitCode = 1;
} finally {
	await client.end();
}
