// Cross-tenant data-plane suite (book lesson 19.12): act as company A and try to
// reach company B's data every way, and prove every attempt fails.
//
// Two tiers are modelled with real Postgres (PGlite, in-process):
//   * a SHARED database holding two shared-tier companies, co-a and co-shared-b,
//     kept apart only by forced row-level security;
//   * a separate DEDICATED database holding the enterprise company co-ent, which
//     a shared-tier connection can never reach because it is a different database.
//
// We act AS app_connector (NOBYPASSRLS), with the company set per transaction,
// exactly like the Worker's tenant router. Run via test:db (node --test). Named
// *.db.mjs so the Workers-runtime runner ignores it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { tenantKey } from "../../src/tenant.ts";
import { PLAYBOOK_QUERIES } from "../../src/sales.ts";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "..", "db", "migrations");

function migrationSql() {
	return readdirSync(migrationsDir)
		.filter((f) => f.endsWith(".sql"))
		.sort()
		.map((f) => readFileSync(join(migrationsDir, f), "utf8"));
}

const TABLES = [
	["categories", "category_id, name"],
	["products", "product_id, name, category_id, list_price"],
	["customers", "customer_id, name, email, city"],
	["orders", "order_id, customer_id, order_date"],
	["order_items", "order_id, product_id, quantity, unit_price"],
];

// Plant a company's rows by copying the demo company's data under a new org_id, as
// the superuser (which bypasses RLS) — the only way to seed a second tenant.
async function plantCompany(db, orgId) {
	for (const [t, cols] of TABLES) {
		await db.exec(
			`INSERT INTO ${t} (org_id, ${cols}) SELECT '${orgId}', ${cols} FROM ${t} WHERE org_id = 'demo-company'`,
		);
	}
}

async function migrated() {
	const db = new PGlite({ extensions: { vector } });
	for (const sql of migrationSql()) await db.exec(sql);
	return db;
}

// The shared database: two shared-tier companies in the same tables.
async function sharedDb() {
	const db = await migrated();
	await plantCompany(db, "co-a");
	await plantCompany(db, "co-shared-b");
	return db;
}

// A dedicated database: one enterprise company, alone.
async function dedicatedDb() {
	const db = await migrated();
	await plantCompany(db, "co-ent");
	return db;
}

// Run fn as app_connector with the company set for this transaction only.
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

// ---- Shared ↔ shared: row-level security is the only fence ------------------

test("guessed order ids: co-a cannot read co-shared-b's orders", async () => {
	const db = await sharedDb();
	// Find a real order id that belongs to co-shared-b (as superuser).
	const victim = await db.query("SELECT order_id FROM orders WHERE org_id = 'co-shared-b' LIMIT 1");
	assert.ok(victim.rows.length === 1, "no co-shared-b order to guess");
	const guessedId = victim.rows[0].order_id;
	await asConnector(db, "co-a", async () => {
		// Order ids are per-company, so this id may also exist for co-a. RLS must
		// return co-a's own row (or nothing) — never co-shared-b's row.
		const r = await db.query("SELECT org_id FROM orders WHERE order_id = $1", [guessedId]);
		assert.ok(
			r.rows.every((row) => row.org_id === "co-a"),
			"co-a read co-shared-b's order by guessing its id",
		);
	});
});

test("WHERE removed: a query with no org_id filter still returns only co-a's rows", async () => {
	const db = await sharedDb();
	await asConnector(db, "co-a", async () => {
		// A tool that forgot its WHERE org_id entirely. RLS must still fence it.
		const r = await db.query("SELECT DISTINCT org_id FROM orders");
		assert.deepEqual(r.rows.map((x) => x.org_id), ["co-a"], "a WHERE-less query leaked other companies");
	});
});

test("write refused: co-a cannot insert a row for co-shared-b (WITH CHECK)", async () => {
	const db = await sharedDb();
	await assert.rejects(
		asConnector(db, "co-a", () =>
			db.query(
				"INSERT INTO categories (org_id, category_id, name) VALUES ('co-shared-b', 9999, 'evil')",
			),
		),
		/row-level security|policy/i,
		"co-a was allowed to write a row tagged as another company",
	);
});

test("import refused across tenants: co-a cannot write an import or imported order for co-shared-b", async () => {
	const db = await sharedDb();
	// A bulk import tagged as another company — the imports header is refused.
	await assert.rejects(
		asConnector(db, "co-a", () =>
			db.query(
				"INSERT INTO imports (org_id, import_id, started_by, total_rows) VALUES ('co-shared-b', 'x', 'u', 1)",
			),
		),
		/row-level security|policy/i,
		"co-a wrote an import header for another company",
	);
	// And an imported order tagged as another company — refused by WITH CHECK too.
	await assert.rejects(
		asConnector(db, "co-a", () =>
			db.query(
				"INSERT INTO orders (org_id, order_id, customer_id, order_date, import_id, import_row) VALUES ('co-shared-b', 999999, 1, '2026-01-01', 'x', 1)",
			),
		),
		/row-level security|policy/i,
		"co-a wrote an imported order for another company",
	);
});

test("fail closed: with no company set, co-a's own query sees nothing", async () => {
	const db = await sharedDb();
	await asConnector(db, null, async () => {
		const r = await db.query("SELECT * FROM orders");
		assert.equal(r.rows.length, 0, "a query with no company set returned rows");
	});
});

// ---- Shared ↔ dedicated: a different database entirely ----------------------

test("co-a's shared connection cannot see the enterprise company's data", async () => {
	const shared = await sharedDb();
	// co-ent lives only in the dedicated database, so it is not even present here.
	const present = await shared.query("SELECT count(*)::int n FROM orders WHERE org_id = 'co-ent'");
	assert.equal(present.rows[0].n, 0, "enterprise data leaked into the shared database");
	// And acting as co-a, asking for co-ent returns nothing regardless.
	await asConnector(shared, "co-a", async () => {
		const r = await shared.query("SELECT * FROM orders WHERE org_id = 'co-ent'");
		assert.equal(r.rows.length, 0);
	});
});

test("the dedicated database shows only the enterprise company", async () => {
	const db = await dedicatedDb();
	await asConnector(db, "co-ent", async () => {
		const r = await db.query("SELECT DISTINCT org_id FROM orders");
		assert.deepEqual(r.rows.map((x) => x.org_id), ["co-ent"]);
	});
});

// ---- Company playbook (step 10): one company never sees another's -----------
// The per-company `company-playbook` skill is rendered from these company_settings
// columns. The skill source reads them with PLAYBOOK_QUERIES.read inside a
// tenant-scoped transaction, so the same RLS that fences every business table
// fences the playbook: acting as co-a, co-shared-b's playbook is unreachable.

async function setPlaybook(db, orgId, targets) {
	// As superuser (bypasses RLS), seed a playbook for a company.
	await db.query(
		`INSERT INTO company_settings (org_id, sales_targets) VALUES ($1, $2)
		 ON CONFLICT (org_id) DO UPDATE SET sales_targets = $2`,
		[orgId, targets],
	);
}

test("playbook read: co-a sees only its own sales targets, never co-shared-b's", async () => {
	const db = await sharedDb();
	await setPlaybook(db, "co-a", "co-a targets");
	await setPlaybook(db, "co-shared-b", "co-shared-b targets");
	await asConnector(db, "co-a", async () => {
		const r = await db.query(PLAYBOOK_QUERIES.read, ["co-a"]);
		assert.equal(r.rows.length, 1);
		assert.equal(r.rows[0].sales_targets, "co-a targets");
		// Even asking for co-shared-b's row by its id returns nothing under RLS.
		const leak = await db.query(PLAYBOOK_QUERIES.read, ["co-shared-b"]);
		assert.equal(leak.rows.length, 0, "co-a read co-shared-b's playbook");
	});
});

// ---- KV keys: a cache entry can never be shared across companies ------------

test("tenant-scoped KV keys never collide between companies", () => {
	const a = tenantKey({ orgId: "co-a" }, "settings");
	const b = tenantKey({ orgId: "co-shared-b" }, "settings");
	const ent = tenantKey({ orgId: "co-ent" }, "settings");
	assert.notEqual(a, b);
	assert.notEqual(a, ent);
	// Simulate KV: a value written under co-a's key is invisible under co-b's key.
	const kv = new Map();
	kv.set(a, JSON.stringify({ currency: "USD" }));
	assert.equal(kv.get(b), undefined, "co-shared-b could read co-a's cached settings");
	assert.equal(kv.get(ent), undefined, "co-ent could read co-a's cached settings");
});
