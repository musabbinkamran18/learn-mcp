// Bulk-import tests (step 12), against real Postgres (PGlite, in-process) so the
// idempotency, batch isolation and refusal paths run exactly as they do in the
// Worker. We apply the real migrations (including 0009) and act AS app_connector
// with the company set for the transaction — the same NOBYPASSRLS role and
// tenant context src/db.ts uses in production.
//
// Run with:  node --test (see the test:db script).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import {
	writeImportRows,
	writeRefusal,
	maybeComplete,
	checkImportAuthority,
} from "../../src/consumer.ts";
import { parseOrdersCsv, MAX_ROWS } from "../../src/imports.ts";
import { IMPORT_WRITES } from "../../src/sales.ts";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "..", "db", "migrations");

function migrationSql() {
	return readdirSync(migrationsDir)
		.filter((f) => f.endsWith(".sql"))
		.sort()
		.map((f) => readFileSync(join(migrationsDir, f), "utf8"));
}

async function freshDb() {
	const db = new PGlite({ extensions: { vector } });
	for (const sql of migrationSql()) await db.exec(sql);
	return db;
}

// Run fn in a transaction AS the connector role with the company set — exactly
// what src/db.ts forTenant does in the Worker, so RLS and grants actually apply.
async function asConnector(db, org, fn) {
	await db.exec("BEGIN");
	try {
		await db.query("SELECT set_config('app.tenant_id', $1, true)", [org]);
		await db.exec("SET LOCAL ROLE app_connector");
		const result = await fn();
		await db.exec("COMMIT");
		return result;
	} catch (err) {
		await db.exec("ROLLBACK").catch(() => {});
		throw err;
	}
}

const ORG = "demo-company";

// Pick a real customer and product the demo company already has (seeded by the
// migrations), as the superuser (which bypasses RLS).
async function sampleIds(db) {
	const c = await db.query(`SELECT customer_id FROM customers WHERE org_id = $1 ORDER BY customer_id LIMIT 1`, [ORG]);
	const p = await db.query(`SELECT product_id FROM products WHERE org_id = $1 ORDER BY product_id LIMIT 1`, [ORG]);
	return { customerId: Number(c.rows[0].customer_id), productId: Number(p.rows[0].product_id) };
}

async function countImportOrders(db, importId) {
	const r = await db.query(`SELECT COUNT(*)::int AS n FROM orders WHERE org_id = $1 AND import_id = $2`, [ORG, importId]);
	return Number(r.rows[0].n);
}
async function rowStatuses(db, importId) {
	const r = await db.query(
		`SELECT status, COUNT(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2 GROUP BY status`,
		[ORG, importId],
	);
	return Object.fromEntries(r.rows.map((x) => [x.status, Number(x.n)]));
}
async function importStatus(db, importId) {
	const r = await db.query(`SELECT status FROM imports WHERE org_id = $1 AND import_id = $2`, [ORG, importId]);
	return r.rows[0]?.status;
}

// ---- Happy path + idempotency ----------------------------------------------

test("writes each row as an order and records it done", async () => {
	const db = await freshDb();
	const { customerId, productId } = await sampleIds(db);
	const importId = "imp-happy";
	const rows = [
		{ rowNumber: 1, customerId, productId, quantity: 2, orderDate: "2026-01-02" },
		{ rowNumber: 2, customerId, productId, quantity: 5, orderDate: null },
	];
	await asConnector(db, ORG, async () => {
		await db.query(IMPORT_WRITES.createImport, [ORG, importId, "user-1", "f.csv", rows.length]);
		const res = await writeImportRows(db, ORG, importId, rows);
		assert.deepEqual(res, { done: 2, failed: 0 });
	});
	assert.equal(await countImportOrders(db, importId), 2);
	assert.deepEqual(await rowStatuses(db, importId), { done: 2 });
});

test("a redelivered message creates nothing twice (idempotent)", async () => {
	const db = await freshDb();
	const { customerId, productId } = await sampleIds(db);
	const importId = "imp-dup";
	const rows = [{ rowNumber: 1, customerId, productId, quantity: 3, orderDate: null }];
	await asConnector(db, ORG, async () => {
		await db.query(IMPORT_WRITES.createImport, [ORG, importId, "user-1", null, rows.length]);
		await writeImportRows(db, ORG, importId, rows);
	});
	// Deliver the SAME message again.
	await asConnector(db, ORG, () => writeImportRows(db, ORG, importId, rows));
	assert.equal(await countImportOrders(db, importId), 1, "the order must exist exactly once");
	assert.deepEqual(await rowStatuses(db, importId), { done: 1 });
});

// ---- Batch isolation: one bad row does not sink the good ones --------------

test("a bad row is recorded failed while the good rows in the batch are written", async () => {
	const db = await freshDb();
	const { customerId, productId } = await sampleIds(db);
	const importId = "imp-mixed";
	const rows = [
		{ rowNumber: 1, customerId, productId, quantity: 1, orderDate: null },
		{ rowNumber: 2, customerId, productId: 999999, quantity: 1, orderDate: null }, // unknown product
		{ rowNumber: 3, customerId, productId, quantity: 4, orderDate: null },
	];
	await asConnector(db, ORG, async () => {
		await db.query(IMPORT_WRITES.createImport, [ORG, importId, "user-1", null, rows.length]);
		const res = await writeImportRows(db, ORG, importId, rows);
		assert.deepEqual(res, { done: 2, failed: 1 });
	});
	assert.equal(await countImportOrders(db, importId), 2, "the two good rows must be written");
	assert.deepEqual(await rowStatuses(db, importId), { done: 2, failed: 1 });
	const fail = await db.query(
		`SELECT reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND status = 'failed'`,
		[ORG, importId],
	);
	assert.match(fail.rows[0].reason, /Product 999999 not found/);
});

// ---- Authority at run time: a removed user's rows are refused, not written --

test("checkImportAuthority refuses a user who is no longer a member", async () => {
	const envelope = { orgId: ORG, userId: "user-gone", requestId: "r1" };
	// Stub D1: the member row is gone, so .first() returns null.
	const removed = { prepare: () => ({ bind: () => ({ first: async () => null }) }) };
	const decision = await checkImportAuthority({ DB: removed }, envelope);
	assert.equal(decision.allowed, false);

	// And a current member is allowed, with their role.
	const present = { prepare: () => ({ bind: () => ({ first: async () => ({ role: "admin" }) }) }) };
	const ok = await checkImportAuthority({ DB: present }, envelope);
	assert.deepEqual(ok, { allowed: true, role: "admin" });
});

test("a removed user's remaining rows are refused, not written", async () => {
	const db = await freshDb();
	const { customerId, productId } = await sampleIds(db);
	const importId = "imp-refused";
	const rows = [
		{ rowNumber: 1, customerId, productId, quantity: 1, orderDate: null },
		{ rowNumber: 2, customerId, productId, quantity: 2, orderDate: null },
	];
	await asConnector(db, ORG, async () => {
		await db.query(IMPORT_WRITES.createImport, [ORG, importId, "user-gone", null, rows.length]);
		// The consumer found the user is no longer a member → refuse the rest.
		await writeRefusal(db, ORG, importId, rows, "The user who started this import is no longer a member of the company.");
	});
	assert.equal(await countImportOrders(db, importId), 0, "a refused import must write NO orders");
	assert.equal(await importStatus(db, importId), "refused");
	assert.deepEqual(await rowStatuses(db, importId), { failed: 2 });
});

// ---- Completion ------------------------------------------------------------

test("maybeComplete marks the import completed only when every row is accounted for", async () => {
	const db = await freshDb();
	const { customerId, productId } = await sampleIds(db);
	const importId = "imp-complete";
	const rows = [
		{ rowNumber: 1, customerId, productId, quantity: 1, orderDate: null },
		{ rowNumber: 2, customerId, productId, quantity: 1, orderDate: null },
	];
	// total is 3 but only 2 rows arrive in this batch → still running.
	await asConnector(db, ORG, async () => {
		await db.query(IMPORT_WRITES.createImport, [ORG, importId, "user-1", null, 3]);
		await writeImportRows(db, ORG, importId, rows);
		await maybeComplete(db, ORG, importId);
	});
	assert.equal(await importStatus(db, importId), "running");

	// The third row arrives → completed.
	await asConnector(db, ORG, async () => {
		await writeImportRows(db, ORG, importId, [{ rowNumber: 3, customerId, productId, quantity: 1, orderDate: null }]);
		await maybeComplete(db, ORG, importId);
	});
	assert.equal(await importStatus(db, importId), "completed");
});

// ---- CSV parsing (pure) ----------------------------------------------------

test("parseOrdersCsv accepts a good file and flags malformed rows", () => {
	const csv = [
		"customer_id,product_id,quantity,order_date",
		"5,3,2,2026-01-02",
		"5,3,1,", // blank date = today
		"5,notanumber,1,2026-01-02", // bad product id
		"5,3", // too few columns
	].join("\n");
	const r = parseOrdersCsv(csv);
	assert.equal(r.error, undefined);
	assert.equal(r.rows.length, 2);
	assert.equal(r.failures.length, 2);
	assert.equal(r.totalDataRows, 4);
	assert.equal(r.rows[1].orderDate, null);
});

test("parseOrdersCsv rejects a wrong header", () => {
	const r = parseOrdersCsv("cust,prod,qty,date\n1,2,3,2026-01-01");
	assert.match(r.error, /header must be exactly/);
});

test("parseOrdersCsv rejects too many rows", () => {
	const body = Array.from({ length: MAX_ROWS + 1 }, () => "5,3,1,2026-01-01").join("\n");
	const r = parseOrdersCsv("customer_id,product_id,quantity,order_date\n" + body);
	assert.match(r.error, /over the .* limit/);
});
