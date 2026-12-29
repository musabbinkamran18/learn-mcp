// Database tests for the sales schema and the named business questions.
//
// These run against a REAL Postgres the test run owns — PGlite, an in-process
// Postgres — not a mock, so a wrong SQL statement actually fails. We apply the
// real migrations from db/migrations/, then run the exact SQL the tools use
// (imported from src/sales.ts), so the queries can never drift from what ships.
//
// Run with:  node --test (see the test:db script). Named *.db.mjs so the
// Workers-runtime vitest runner (vp test) ignores it.

import { test, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { BUSINESS_QUESTIONS, QUESTION_KEYS, COMPARISONS } from "../../src/sales.ts";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "..", "db", "migrations");

const db = new PGlite({ extensions: { vector } });

before(async () => {
	const files = readdirSync(migrationsDir)
		.filter((f) => f.endsWith(".sql"))
		.sort();
	for (const file of files) {
		await db.exec(readFileSync(join(migrationsDir, file), "utf8"));
	}
	// Give a second company identical data, so the cross-tenant tests are real.
	for (const t of ["categories", "products", "customers", "orders", "order_items"]) {
		const cols = (await db.query(`SELECT * FROM ${t} WHERE org_id = 'demo-company' LIMIT 0`)).fields.map(
			(f) => f.name,
		);
		const rest = cols.filter((c) => c !== "org_id").join(", ");
		await db.exec(
			`INSERT INTO ${t} (org_id, ${rest}) SELECT 'other-co', ${rest} FROM ${t} WHERE org_id = 'demo-company'`,
		);
	}
});

test("every named question runs and returns rows for the demo company", async () => {
	for (const key of QUESTION_KEYS) {
		const res = await db.query(BUSINESS_QUESTIONS[key].sql, ["demo-company"]);
		assert.ok(res.rows.length >= 1, `${key} returned no rows`);
	}
});

test("total_revenue is the known figure (200490.00)", async () => {
	const res = await db.query(BUSINESS_QUESTIONS.total_revenue.sql, ["demo-company"]);
	assert.equal(Number(res.rows[0].total_revenue), 200490);
});

test("monthly_revenue covers all 12 months", async () => {
	const res = await db.query(BUSINESS_QUESTIONS.monthly_revenue.sql, ["demo-company"]);
	assert.equal(res.rows.length, 12);
});

test("queries are scoped to the company — an unknown company sees nothing", async () => {
	const res = await db.query(BUSINESS_QUESTIONS.total_revenue.sql, ["nobody"]);
	assert.equal(res.rows[0].total_revenue, null); // SUM over zero rows is NULL
});

test("no cross-tenant bleed — each company sees only its own data", async () => {
	const demo = await db.query(BUSINESS_QUESTIONS.total_revenue.sql, ["demo-company"]);
	const other = await db.query(BUSINESS_QUESTIONS.total_revenue.sql, ["other-co"]);
	assert.equal(Number(demo.rows[0].total_revenue), 200490);
	assert.equal(Number(other.rows[0].total_revenue), 200490);

	// demo-company must have exactly its 8 customers, not 16.
	const count = await db.query(`SELECT COUNT(*)::int AS n FROM customers WHERE org_id = $1`, [
		"demo-company",
	]);
	assert.equal(count.rows[0].n, 8);
});

test("compare_designs: the flat table has the anomaly, the normalized tables don't", async () => {
	const flat = await db.query(COMPARISONS.customer_cities.flatSql);
	const normalized = await db.query(COMPARISONS.customer_cities.normalizedSql, ["demo-company"]);
	assert.equal(flat.rows[0].customers_with_multiple_cities, 1); // Noor Traders
	assert.equal(normalized.rows[0].customers_with_multiple_cities, 0);
});

test("normalization preserves total revenue (flat total == normalized total)", async () => {
	const flat = await db.query(COMPARISONS.total_revenue.flatSql);
	const normalized = await db.query(COMPARISONS.total_revenue.normalizedSql, ["demo-company"]);
	assert.equal(Number(flat.rows[0].total_revenue), Number(normalized.rows[0].total_revenue));
});
