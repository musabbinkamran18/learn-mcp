// Search-by-meaning cross-tenant suite (step 8). Vectors add a NEW way to read a
// row (nearest-neighbour), so we prove it is fenced to the signed-in company just
// like every other read: one company's search must never return another company's
// passage or product, even when the other company holds the single closest match.
//
// Real Postgres via PGlite (with pgvector), acting AS app_connector (NOBYPASSRLS)
// with the company set per transaction — exactly like the Worker's tenant router.
// Passages are embedded with the SAME deterministic test embedder the Worker uses
// under EMBEDDER=test, and searched with the SAME SQL the tools run, so this tests
// the real query, offline. Named *.db.mjs so the Workers-runtime runner skips it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { testEmbed, toVectorLiteral } from "../../src/embeddings.ts";
import { SEARCH_POLICY_SQL, SEARCH_PRODUCTS_SQL, POLICY_SEARCH_LIMIT, PRODUCT_SEARCH_LIMIT } from "../../src/sales.ts";

const here = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(here, "..", "..", "db", "migrations");

async function migrated() {
	const db = new PGlite({ extensions: { vector } });
	for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
		await db.exec(readFileSync(join(migrationsDir, f), "utf8"));
	}
	return db;
}

// Seed a company's policy passages as the superuser (which bypasses RLS) — the
// only way to plant a second tenant whose rows we then try to reach.
async function plantPolicy(db, orgId, documentId, title, rules) {
	await db.query(
		`INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)`,
		[orgId, documentId, title],
	);
	for (let i = 0; i < rules.length; i++) {
		await db.query(
			`INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
			 VALUES ($1, $2, $3, $4, $5::vector)`,
			[orgId, documentId, i + 1, rules[i], toVectorLiteral(testEmbed(rules[i]))],
		);
	}
}

async function plantProduct(db, orgId, productId, name, description) {
	await db.query(
		`INSERT INTO categories (org_id, category_id, name) VALUES ($1, 1, 'general') ON CONFLICT DO NOTHING`,
		[orgId],
	);
	await db.query(
		`INSERT INTO products (org_id, product_id, name, category_id, list_price, description, description_embedding)
		 VALUES ($1, $2, $3, 1, 10.00, $4, $5::vector)`,
		[orgId, productId, name, description, toVectorLiteral(testEmbed(description))],
	);
}

// Run fn as app_connector with the company set for this transaction only.
async function asConnector(db, tenant, fn) {
	await db.exec("BEGIN");
	try {
		await db.query("SELECT set_config('app.tenant_id', $1, true)", [tenant]);
		await db.exec("SET LOCAL ROLE app_connector");
		const result = await fn();
		await db.exec("COMMIT");
		return result;
	} catch (err) {
		await db.exec("ROLLBACK").catch(() => {});
		throw err;
	}
}

// The company B secret: a passage whose words match a very specific question, so
// that WITHOUT the company fence it would be the single closest match for co-a.
const SECRET = "The confidential override code for company B is zzqqxx wobble frobnicate.";
const SECRET_QUESTION = "zzqqxx wobble frobnicate override code";

test("policy search: co-a never sees co-b's passage, even the closest match", async () => {
	const db = await migrated();
	await plantPolicy(db, "co-a", "discounts", "Discount policy", [
		"A new customer may be given up to 10% off their first order.",
		"A standing customer may be given up to 25% off a large order.",
	]);
	await plantPolicy(db, "co-b", "secret", "Secret", [SECRET]);

	// Sanity: co-b, searching its own policies, finds the secret passage.
	const own = await asConnector(db, "co-b", () =>
		db.query(SEARCH_POLICY_SQL, ["co-b", toVectorLiteral(testEmbed(SECRET_QUESTION)), POLICY_SEARCH_LIMIT]),
	);
	assert.ok(
		own.rows.some((r) => r.content === SECRET),
		"co-b could not find its own passage — the search itself is broken",
	);

	// The fence: co-a, asking the exact question co-b has the best match for, must
	// never receive co-b's passage.
	const leaked = await asConnector(db, "co-a", () =>
		db.query(SEARCH_POLICY_SQL, ["co-a", toVectorLiteral(testEmbed(SECRET_QUESTION)), POLICY_SEARCH_LIMIT]),
	);
	assert.ok(
		leaked.rows.every((r) => r.content !== SECRET && !r.content.includes("zzqqxx")),
		"co-a's policy search returned co-b's passage",
	);
});

test("policy search: with no company set, the search returns nothing (fail closed)", async () => {
	const db = await migrated();
	await plantPolicy(db, "co-a", "secret", "Secret", [SECRET]);
	await asConnector(db, null, async () => {
		const r = await db.query(SEARCH_POLICY_SQL, [
			"co-a",
			toVectorLiteral(testEmbed(SECRET_QUESTION)),
			POLICY_SEARCH_LIMIT,
		]);
		assert.equal(r.rows.length, 0, "a vector search with no company set returned rows");
	});
});

test("product search: co-a never sees co-b's product, even the closest match", async () => {
	const db = await migrated();
	await plantProduct(db, "co-a", 1, "Mango Juice", "A sweet mango fruit juice drink.");
	await plantProduct(db, "co-b", 1, "Secret Widget", "zzqqxx wobble frobnicate confidential company B gadget.");

	const leaked = await asConnector(db, "co-a", () =>
		db.query(SEARCH_PRODUCTS_SQL, [
			"co-a",
			toVectorLiteral(testEmbed("zzqqxx wobble frobnicate gadget")),
			PRODUCT_SEARCH_LIMIT,
		]),
	);
	assert.ok(
		leaked.rows.every((r) => !r.description.includes("zzqqxx")),
		"co-a's product search returned co-b's product",
	);
});
