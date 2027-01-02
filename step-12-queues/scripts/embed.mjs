#!/usr/bin/env node
// Load one company's sales policies (and embed its product descriptions) so the
// server can search them by meaning.
//
// Usage:  node scripts/embed.mjs <org_id> <profile>
//   <org_id>   your company's id (the organizationId the server resolves from your
//              login — the same id you pass to scripts/seed.mjs).
//   <profile>  "a" or "b" — which policy set to load (see scripts/policies.mjs).
//              Give each of your two test companies a different profile so the same
//              question gets each company's own, correctly-cited answer.
//
// This runs on YOUR machine, not in the Worker, so it can't use the AI binding. It
// calls Workers AI over HTTP with an API token. The token is read from a
// git-ignored file and is named WORKERS_AI_API_TOKEN on purpose — NOT
// CLOUDFLARE_API_TOKEN, which `cf` would also pick up and use for deploys.
//
// It writes as the OWNER (DATABASE_URL), the same role the migrations use, but
// still sets the company for the transaction, because row-level security is FORCED
// on the policy tables — so an INSERT only succeeds for the company that is set.
//
// Idempotent: re-running replaces each document's passages (and bumps its version),
// and only embeds product descriptions that don't have an embedding yet.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";
import { POLICY_SETS, POLICY_PROFILES } from "./policies.mjs";

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const EMBEDDING_DIMENSIONS = 1024;

const scriptDir = dirname(fileURLToPath(import.meta.url));

// Read KEY=VALUE pairs from .dev.vars, with real environment variables winning.
function loadVars() {
	const vars = {};
	try {
		const text = readFileSync(join(scriptDir, "..", ".dev.vars"), "utf8");
		for (const line of text.split(/\r?\n/)) {
			const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/);
			if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, "");
		}
	} catch {
		// no .dev.vars — rely on the environment
	}
	return { ...vars, ...process.env };
}

const orgId = process.argv[2];
const profile = process.argv[3];
if (!orgId || !profile) {
	console.error("Usage: node scripts/embed.mjs <org_id> <profile: a|b>");
	process.exit(1);
}
if (orgId === "demo-company") {
	console.error("Refusing to embed onto demo-company; pass your real company id.");
	process.exit(1);
}
const set = POLICY_SETS[profile];
if (!set) {
	console.error(`Unknown profile "${profile}". Choose one of: ${POLICY_PROFILES.join(", ")}`);
	process.exit(1);
}

const vars = loadVars();
const connectionString = vars.DATABASE_URL;
const accountId = vars.CLOUDFLARE_ACCOUNT_ID;
const apiToken = vars.WORKERS_AI_API_TOKEN;
if (!connectionString) {
	console.error("DATABASE_URL is not set (env or .dev.vars).");
	process.exit(1);
}
if (!accountId || !apiToken) {
	console.error(
		"CLOUDFLARE_ACCOUNT_ID and WORKERS_AI_API_TOKEN must be set (env or .dev.vars) to call Workers AI.",
	);
	process.exit(1);
}

// Embed texts with the real model over HTTP. Batched so a long list is one or two
// calls. Fails loudly unless every vector has exactly 1,024 numbers — the same
// check the Worker's embed() helper makes, for the same reason.
async function embedTexts(texts) {
	const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${EMBEDDING_MODEL}`;
	const out = [];
	for (let i = 0; i < texts.length; i += 50) {
		const batch = texts.slice(i, i + 50);
		const res = await fetch(url, {
			method: "POST",
			headers: { Authorization: `Bearer ${apiToken}`, "Content-Type": "application/json" },
			body: JSON.stringify({ text: batch, truncate_inputs: true }),
		});
		if (!res.ok) {
			throw new Error(`Workers AI returned ${res.status}: ${await res.text()}`);
		}
		const json = await res.json();
		const vectors = json?.result?.data;
		if (!Array.isArray(vectors) || vectors.length !== batch.length) {
			throw new Error(`Workers AI returned ${vectors?.length ?? 0} vectors for ${batch.length} texts.`);
		}
		for (const v of vectors) {
			if (!Array.isArray(v) || v.length !== EMBEDDING_DIMENSIONS) {
				throw new Error(`Embedding has ${v?.length} numbers, expected ${EMBEDDING_DIMENSIONS}.`);
			}
			out.push(v);
		}
	}
	return out;
}

const toVectorLiteral = (v) => `[${v.join(",")}]`;

const client = new pg.Client({ connectionString, ssl: true });
client.on("error", (err) => console.error("pg error:", err.message));

await client.connect();
try {
	await client.query("BEGIN");
	await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

	// ---- Policies: one passage per rule ------------------------------------
	for (const [documentId, doc] of Object.entries(set.documents)) {
		const vectors = await embedTexts(doc.rules);
		await client.query(
			`INSERT INTO policy_documents (org_id, document_id, title, version, updated_at)
			 VALUES ($1, $2, $3, 1, now())
			 ON CONFLICT (org_id, document_id)
			 DO UPDATE SET title = EXCLUDED.title, version = policy_documents.version + 1, updated_at = now()`,
			[orgId, documentId, doc.title],
		);
		// Replace this document's passages so a reload reflects the current rules.
		await client.query(`DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`, [
			orgId,
			documentId,
		]);
		for (let line = 0; line < doc.rules.length; line++) {
			await client.query(
				`INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
				 VALUES ($1, $2, $3, $4, $5::vector)`,
				[orgId, documentId, line + 1, doc.rules[line], toVectorLiteral(vectors[line])],
			);
		}
		console.log(`  ${documentId}: ${doc.rules.length} passages embedded`);
	}

	// ---- Product descriptions: embed those that don't have one yet ---------
	const products = await client.query(
		`SELECT product_id, description FROM products
		 WHERE org_id = $1 AND description IS NOT NULL AND description_embedding IS NULL
		 ORDER BY product_id`,
		[orgId],
	);
	if (products.rows.length > 0) {
		const vectors = await embedTexts(products.rows.map((r) => r.description));
		for (let i = 0; i < products.rows.length; i++) {
			await client.query(
				`UPDATE products SET description_embedding = $3::vector
				 WHERE org_id = $1 AND product_id = $2`,
				[orgId, products.rows[i].product_id, toVectorLiteral(vectors[i])],
			);
		}
	}
	console.log(`  products: ${products.rows.length} descriptions embedded`);

	await client.query("COMMIT");
	console.log(`Embedded policies (profile "${profile}") and products for org '${orgId}'.`);
} catch (err) {
	await client.query("ROLLBACK").catch(() => {});
	console.error("Embed failed, rolled back:", err.message);
	process.exitCode = 1;
} finally {
	await client.end();
}
