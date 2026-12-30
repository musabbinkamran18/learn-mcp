// Row-level-security tests: the data matrix, three planted bugs, and the query
// check (book lessons 19.8, 19.9, 19.10, 19.12).
//
// These run against real Postgres (PGlite, in-process) so the policies actually
// run. We apply the real migrations from db/migrations/, including 0004 which
// creates the app_connector role and the policies, then act AS app_connector —
// a NOBYPASSRLS role, exactly like the deployed Worker — so the policies apply.
// (PGlite's default user is a superuser, which bypasses RLS; the query check
// uses that on purpose, to stand in for "a role that can bypass RLS".)
//
// Run with:  node --test (see the test:db script). Named *.db.mjs so the
// Workers-runtime vitest runner (vp test) ignores it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import {
	BUSINESS_QUESTIONS,
	COMPARISONS,
	buildListOrdersQuery,
	ORDER_WRITES,
	TENANT_QUERIES,
} from "../../src/sales.ts";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "..", "db", "migrations");

function migrationSql() {
	return readdirSync(migrationsDir)
		.filter((f) => f.endsWith(".sql"))
		.sort()
		.map((f) => readFileSync(join(migrationsDir, f), "utf8"));
}

// A fresh database with the real schema + policies. demoOnly=false also copies
// the demo company's rows into a second company, 'other-co' (as the superuser,
// which bypasses RLS — that is how we plant a second tenant to try to reach).
async function freshDb({ withOtherCo = true } = {}) {
	const db = new PGlite({ extensions: { vector } });
	for (const sql of migrationSql()) await db.exec(sql);
	if (withOtherCo) {
		for (const [t, cols] of TABLES) {
			await db.exec(
				`INSERT INTO ${t} (org_id, ${cols}) SELECT 'other-co', ${cols} FROM ${t} WHERE org_id = 'demo-company'`,
			);
		}
	}
	return db;
}

const TABLES = [
	["categories", "category_id, name"],
	["products", "product_id, name, category_id, list_price"],
	["customers", "customer_id, name, email, city"],
	["orders", "order_id, customer_id, order_date"],
	["order_items", "order_id, product_id, quantity, unit_price"],
];

// Run fn in a transaction AS the connector role, with the company set for that
// transaction only — exactly what src/db.ts forTenant does in the Worker.
// tenant=null means "forgot to set the company" (the bug 2 case).
async function asConnector(db, tenant, fn) {
	await db.exec("BEGIN");
	try {
		if (tenant !== null) {
			await db.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
		}
		await db.exec("SET LOCAL ROLE app_connector");
		const result = await fn();
		await db.exec("COMMIT");
		return result;
	} catch (err) {
		await db.exec("ROLLBACK").catch(() => {});
		throw err;
	}
}

// ---- The connector role itself ---------------------------------------------

test("the connector role has NOBYPASSRLS (it can never skip a policy)", async () => {
	const db = await freshDb({ withOtherCo: false });
	const r = await db.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = 'app_connector'");
	assert.equal(r.rows.length, 1, "app_connector role was not created");
	assert.equal(r.rows[0].rolbypassrls, false);
});

test("the connector cannot change the schema or TRUNCATE", async () => {
	const db = await freshDb({ withOtherCo: false });
	await assert.rejects(
		asConnector(db, "demo-company", () => db.query("CREATE TABLE evil (x int)")),
		/permission denied|must be owner/i,
	);
	await assert.rejects(
		asConnector(db, "demo-company", () => db.query("TRUNCATE customers")),
		/permission denied|must be owner/i,
	);
});

// ---- The data matrix -------------------------------------------------------
// Acting as one company (demo-company) against every table, proving it can see
// and write only its own rows, never other-co's — even though other-co's rows
// are right there in the same tables.

test("data matrix: a company sees ONLY its own rows in every table", async () => {
	const db = await freshDb();
	await asConnector(db, "demo-company", async () => {
		for (const [t] of TABLES) {
			// No WHERE clause: if RLS works, only demo-company's rows come back.
			const all = await db.query(`SELECT DISTINCT org_id FROM ${t}`);
			assert.deepEqual(
				all.rows.map((x) => x.org_id),
				["demo-company"],
				`${t} exposed another company's rows`,
			);
		}
	});
});

test("data matrix: a company can see its own data through every read tool", async () => {
	const db = await freshDb();
	await asConnector(db, "demo-company", async () => {
		for (const key of Object.keys(BUSINESS_QUESTIONS)) {
			const r = await db.query(BUSINESS_QUESTIONS[key].sql, ["demo-company"]);
			assert.ok(r.rows.length >= 1, `${key} returned nothing for its own company`);
		}
		const totals = await db.query(BUSINESS_QUESTIONS.total_revenue.sql, ["demo-company"]);
		assert.equal(Number(totals.rows[0].total_revenue), 200490);
	});
});

test("data matrix: writing a row for another company is refused (WITH CHECK)", async () => {
	const db = await freshDb();
	await assert.rejects(
		asConnector(db, "demo-company", () =>
			db.query(
				"INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ('other-co', 9999, 'Mallory', 'm@x.co', 'Nowhere')",
			),
		),
		/row-level security/i,
		"a cross-company insert should be refused by WITH CHECK",
	);
});

test("data matrix: with no company set, the query fails closed (sees nothing)", async () => {
	const db = await freshDb();
	await asConnector(db, null, async () => {
		const r = await db.query("SELECT COUNT(*)::int AS n FROM customers");
		assert.equal(r.rows[0].n, 0, "a query with no company set must see no rows");
	});
});

// ---- Planted bug 1: WITH CHECK (true) --------------------------------------
// A policy that checks nothing on write lets a tool insert a row for another
// company. The data matrix catches it: the cross-company insert now succeeds.

test("bug 1 (WITH CHECK true) is CAUGHT by the data matrix", async () => {
	const db = await freshDb();
	await db.exec("DROP POLICY tenant_isolation ON customers");
	await db.exec(
		`CREATE POLICY tenant_isolation ON customers FOR ALL
		 USING (org_id = current_setting('app.tenant_id', true))
		 WITH CHECK (true)`,
	);
	// The matrix's "writing another company's row is refused" check would now
	// FAIL, because the insert succeeds. We assert the leak to prove the catch.
	await asConnector(db, "demo-company", () =>
		db.query(
			"INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ('other-co', 9999, 'Mallory', 'm@x.co', 'Nowhere')",
		),
	);
	const leaked = await db.query(
		"SELECT COUNT(*)::int AS n FROM customers WHERE org_id = 'other-co' AND customer_id = 9999",
	);
	assert.equal(leaked.rows[0].n, 1, "the bug let a row be written for another company");
});

// ---- Planted bug 2: a query outside forTenant (no set_config) --------------
// If a tool forgets to set the company, forced RLS fails closed, so the tool
// returns nothing for its OWN company. The data matrix catches it: the
// "can see its own data" check fails.

test("bug 2 (no set_config) is CAUGHT by the data matrix", async () => {
	const db = await freshDb();
	// Same read as the real tool, but without setting the company first.
	const rows = await asConnector(db, null, () =>
		db.query(BUSINESS_QUESTIONS.total_revenue.sql, ["demo-company"]).then((r) => r.rows),
	);
	// SUM over zero visible rows is NULL — the company can't see its own data.
	assert.equal(rows[0].total_revenue, null);
});

// ---- Planted bug 3: a query with no org_id filter --------------------------
// RLS still hides the other company, so acting AS a company you see the right
// answer — the data matrix CANNOT catch it. Only a check that runs the query
// where RLS can't help (as a bypassing role, below) catches it.

const STRIPPED_TOTAL = `SELECT SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS total_revenue FROM order_items oi`;

test("bug 3 (no org_id filter) is NOT caught by the data matrix", async () => {
	const db = await freshDb();
	const rows = await asConnector(db, "demo-company", () =>
		db.query(STRIPPED_TOTAL).then((r) => r.rows),
	);
	// Despite the missing filter, RLS limits the rows to demo-company, so the
	// answer is still correct — the matrix sees nothing wrong.
	assert.equal(Number(rows[0].total_revenue), 200490);
});

// ---- The query check -------------------------------------------------------
// Run each business query as a role that BYPASSES RLS (here, PGlite's superuser)
// against a database holding two companies, and compare it with the same query
// against a database holding only one. A query that filters by org_id gives the
// same answer either way; a query missing its filter leaks the second company,
// so the two answers differ. This is the only check that catches bug 3.

function readChecks() {
	const list = buildListOrdersQuery("demo-company", {
		startDate: null,
		endDate: null,
		customer: null,
		product: null,
		cursor: null,
	});
	return [
		...Object.entries(BUSINESS_QUESTIONS).map(([name, q]) => ({
			name,
			sql: q.sql,
			values: ["demo-company"],
		})),
		{ name: "customer_cities", sql: COMPARISONS.customer_cities.normalizedSql, values: ["demo-company"] },
		{ name: "list_orders", sql: list.text, values: list.values },
		{ name: "nextOrderId", sql: ORDER_WRITES.nextOrderId, values: ["demo-company"] },
	];
}

test("query check: every business query filters by org_id (catches bug 3)", async () => {
	const both = await freshDb({ withOtherCo: true }); // superuser sees both orgs
	const only = await freshDb({ withOtherCo: false }); // only demo-company exists
	for (const { name, sql, values } of readChecks()) {
		const a = (await both.query(sql, values)).rows;
		const b = (await only.query(sql, values)).rows;
		assert.deepEqual(a, b, `${name} leaks another company's rows when RLS is bypassed`);
	}
});

test("query check proves it: the stripped query fails the same check", async () => {
	const both = await freshDb({ withOtherCo: true });
	const only = await freshDb({ withOtherCo: false });
	const a = (await both.query(STRIPPED_TOTAL)).rows;
	const b = (await only.query(STRIPPED_TOTAL)).rows;
	// With two companies visible the total is doubled — the check would fail,
	// which is exactly how it catches a query that relies on RLS alone.
	assert.notDeepEqual(a, b);
	assert.equal(Number(a[0].total_revenue), 2 * Number(b[0].total_revenue));
});

// A cheap lexical guard too: every shipped tenant query mentions org_id, so a
// query that drops the column entirely is caught even before it runs.
test("every shipped tenant query references org_id", () => {
	for (const sql of TENANT_QUERIES) {
		assert.match(sql, /org_id/, "a tenant query has no org_id reference at all");
	}
});
