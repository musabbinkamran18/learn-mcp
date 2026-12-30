#!/usr/bin/env node
// Measure retrieval against evals/retrieval.json, so a change that makes search
// worse fails the build before a user ever sees a wrong citation (book 19.16).
//
// Two numbers, for the two ways search can fail:
//   * found-in-the-top-three — of the questions the policies answer, how many
//     return the expected document and line in the top three, above the threshold;
//   * correct abstentions — of the off-topic questions, how many correctly return
//     nothing (the best match is below the threshold).
//
// Modes:
//   npm run eval:retrieval                 deterministic test embedder, in-memory
//                                          PGlite, no network — this is what CI runs.
//   npm run eval:retrieval -- --real       the real bge-m3 model over HTTP against
//                                          your Neon data, to tune the threshold.
//                                          Needs DATABASE_URL, CLOUDFLARE_ACCOUNT_ID,
//                                          WORKERS_AI_API_TOKEN, and the two org ids
//                                          in EVAL_ORG_A and EVAL_ORG_B (.dev.vars).
//
// A threshold other than the shipped one can be tried with --threshold=0.45.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { testEmbed, toVectorLiteral } from "../src/embeddings.ts";
import {
	SEARCH_POLICY_SQL,
	POLICY_SEARCH_LIMIT,
	POLICY_SIMILARITY_THRESHOLD,
} from "../src/sales.ts";
import { POLICY_SETS } from "./policies.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const real = process.argv.includes("--real");
const thresholdArg = process.argv.find((a) => a.startsWith("--threshold="));
// The real model's similarities (0.47-0.88 here) are not on the same scale as the
// deterministic test embedder's, so each mode uses its own default threshold: the
// shipped tool threshold for the real model, and a fixed test-mode threshold that
// is purely a regression guard for CI. Override either with --threshold=0.xx.
const TEST_THRESHOLD = 0.4;
const threshold = thresholdArg
	? Number(thresholdArg.split("=")[1])
	: real
		? POLICY_SIMILARITY_THRESHOLD
		: TEST_THRESHOLD;

const EMBEDDING_MODEL = "@cf/baai/bge-m3";
const questions = JSON.parse(readFileSync(join(here, "..", "evals", "retrieval.json"), "utf8")).questions;

function loadVars() {
	const vars = {};
	try {
		for (const line of readFileSync(join(here, "..", ".dev.vars"), "utf8").split(/\r?\n/)) {
			const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/);
			if (m) vars[m[1]] = m[2].replace(/^["']|["']$/g, "");
		}
	} catch {
		/* rely on env */
	}
	return { ...vars, ...process.env };
}

// ---- Build the two search backends -----------------------------------------
// Each returns { search(orgKey, question) -> rows } and the org id for a profile.

async function testBackend() {
	const { PGlite } = await import("@electric-sql/pglite");
	const { vector } = await import("@electric-sql/pglite/vector");
	const migrationsDir = join(here, "..", "db", "migrations");
	const db = new PGlite({ extensions: { vector } });
	for (const f of readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort()) {
		await db.exec(readFileSync(join(migrationsDir, f), "utf8"));
	}
	const orgFor = { a: "eval-a", b: "eval-b" };
	for (const [profile, org] of Object.entries(orgFor)) {
		for (const [documentId, doc] of Object.entries(POLICY_SETS[profile].documents)) {
			await db.query(`INSERT INTO policy_documents (org_id, document_id, title) VALUES ($1, $2, $3)`, [
				org,
				documentId,
				doc.title,
			]);
			for (let i = 0; i < doc.rules.length; i++) {
				await db.query(
					`INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1,$2,$3,$4,$5::vector)`,
					[org, documentId, i + 1, doc.rules[i], toVectorLiteral(testEmbed(doc.rules[i]))],
				);
			}
		}
	}
	return {
		orgFor,
		async search(org, question) {
			const r = await db.query(SEARCH_POLICY_SQL, [org, toVectorLiteral(testEmbed(question)), POLICY_SEARCH_LIMIT]);
			return r.rows;
		},
		async close() {
			await db.close();
		},
	};
}

async function realBackend() {
	const pg = (await import("pg")).default;
	const vars = loadVars();
	const { DATABASE_URL, CLOUDFLARE_ACCOUNT_ID, WORKERS_AI_API_TOKEN, EVAL_ORG_A, EVAL_ORG_B } = vars;
	if (!DATABASE_URL || !CLOUDFLARE_ACCOUNT_ID || !WORKERS_AI_API_TOKEN || !EVAL_ORG_A || !EVAL_ORG_B) {
		throw new Error(
			"--real needs DATABASE_URL, CLOUDFLARE_ACCOUNT_ID, WORKERS_AI_API_TOKEN, EVAL_ORG_A and EVAL_ORG_B set.",
		);
	}
	const client = new pg.Client({ connectionString: DATABASE_URL, ssl: true });
	await client.connect();
	const url = `https://api.cloudflare.com/client/v4/accounts/${CLOUDFLARE_ACCOUNT_ID}/ai/run/${EMBEDDING_MODEL}`;
	async function embedReal(text) {
		const res = await fetch(url, {
			method: "POST",
			headers: { Authorization: `Bearer ${WORKERS_AI_API_TOKEN}`, "Content-Type": "application/json" },
			body: JSON.stringify({ text: [text], truncate_inputs: true }),
		});
		if (!res.ok) throw new Error(`Workers AI ${res.status}: ${await res.text()}`);
		return (await res.json()).result.data[0];
	}
	return {
		orgFor: { a: EVAL_ORG_A, b: EVAL_ORG_B },
		async search(org, question) {
			const vec = toVectorLiteral(await embedReal(question));
			// Scope by org via the query's WHERE org_id = $1 (RLS is the Worker's path;
			// here we read as the owner for measurement only).
			const r = await client.query(SEARCH_POLICY_SQL, [org, vec, POLICY_SEARCH_LIMIT]);
			return r.rows;
		},
		async close() {
			await client.end();
		},
	};
}

// ---- Run --------------------------------------------------------------------

const backend = real ? await realBackend() : await testBackend();

let answerable = 0;
let found = 0;
let abstainExpected = 0;
let abstainCorrect = 0;
const rows = [];

for (const q of questions) {
	const org = backend.orgFor[q.company];
	const result = await backend.search(org, q.question);
	const top1 = result.length > 0 ? Number(result[0].similarity) : 0;
	const abstained = result.length === 0 || top1 < threshold;

	if (q.expect === "abstain") {
		abstainExpected++;
		const ok = abstained;
		if (ok) abstainCorrect++;
		rows.push([q.company, ok ? "OK " : "BAD", "abstain", abstained ? "abstained" : `returned (${top1.toFixed(2)})`]);
	} else {
		answerable++;
		const inTop3 = result.some((r) => r.document_id === q.expect.document && r.line === q.expect.line);
		const ok = !abstained && inTop3;
		if (ok) found++;
		rows.push([
			q.company,
			ok ? "OK " : "BAD",
			`${q.expect.document}:${q.expect.line}`,
			abstained ? `abstained (${top1.toFixed(2)})` : inTop3 ? `top-3 (${top1.toFixed(2)})` : `missed (${top1.toFixed(2)})`,
		]);
	}
}
await backend.close();

console.log(`\nRetrieval eval — ${real ? "REAL bge-m3" : "test embedder"}, threshold ${threshold}\n`);
for (const [co, verdict, expected, got] of rows) {
	console.log(`  [${verdict}] ${co}  expect ${expected.padEnd(14)} ${got}`);
}
console.log(`\n  found-in-top-three:  ${found}/${answerable}`);
console.log(`  correct abstentions: ${abstainCorrect}/${abstainExpected}\n`);

const pass = found === answerable && abstainCorrect === abstainExpected;
if (!pass) {
	console.error("Retrieval eval FAILED: a number dropped below the bar.");
	process.exit(1);
}
console.log("Retrieval eval passed.");
