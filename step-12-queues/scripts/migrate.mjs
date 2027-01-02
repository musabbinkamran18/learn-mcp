#!/usr/bin/env node
// Numbered migration runner.
//
// Applies every .sql file in db/migrations/ that has not run yet, in filename
// order, each inside its own transaction, and records it in a _migrations table.
// This is the bootcamp's rule in code: migrations are numbered, applied once, in
// order, so every database (your dev branch, step-05, a teammate's) ends up the
// same. It is idempotent — a second run applies nothing.
//
// We hand-roll this instead of pulling in a migration library: it is ~60 lines,
// has no dependencies beyond pg, and makes the "applied once, in order" idea
// something you can read end to end.
//
// Usage:  npm run migrate
// Reads DATABASE_URL from the environment, or from .dev.vars for local runs.

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(scriptDir, "..", "db", "migrations");

// Prefer a real environment variable; fall back to the DATABASE_URL line in
// .dev.vars so `npm run migrate` works locally without exporting it by hand.
function loadDatabaseUrl() {
	if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
	try {
		const devVars = readFileSync(join(scriptDir, "..", ".dev.vars"), "utf8");
		for (const line of devVars.split(/\r?\n/)) {
			const match = line.match(/^\s*DATABASE_URL\s*=\s*(.+?)\s*$/);
			if (match) return match[1].replace(/^["']|["']$/g, "");
		}
	} catch {
		// no .dev.vars — fall through to the error below
	}
	return undefined;
}

const connectionString = loadDatabaseUrl();
if (!connectionString) {
	console.error(
		"DATABASE_URL is not set. Add it to .dev.vars or export it, then run again.",
	);
	process.exit(1);
}

const client = new pg.Client({ connectionString, ssl: true });
client.on("error", (err) => console.error("pg error:", err.message));

await client.connect();
try {
	// The ledger of applied migrations. Its own existence is the first thing we
	// ensure, so the very first real migration has somewhere to be recorded.
	await client.query(`
		CREATE TABLE IF NOT EXISTS _migrations (
			filename   text PRIMARY KEY,
			applied_at timestamptz NOT NULL DEFAULT now()
		)
	`);

	const applied = new Set(
		(await client.query("SELECT filename FROM _migrations")).rows.map(
			(row) => row.filename,
		),
	);

	const files = readdirSync(migrationsDir)
		.filter((name) => name.endsWith(".sql"))
		.sort();

	let count = 0;
	for (const file of files) {
		if (applied.has(file)) continue;
		const sql = readFileSync(join(migrationsDir, file), "utf8");
		process.stdout.write(`Applying ${file} ... `);
		try {
			await client.query("BEGIN");
			await client.query(sql);
			await client.query("INSERT INTO _migrations (filename) VALUES ($1)", [file]);
			await client.query("COMMIT");
			console.log("done");
			count++;
		} catch (err) {
			await client.query("ROLLBACK");
			console.log("failed, rolled back");
			throw err;
		}
	}

	console.log(count === 0 ? "Already up to date." : `Applied ${count} migration(s).`);
} finally {
	await client.end();
}
