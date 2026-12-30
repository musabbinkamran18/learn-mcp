#!/usr/bin/env node
// Apply the numbered migrations in db/migrations/ to EVERY tenant database.
//
// With shared tables, one migration run changes every shared-tier company at once
// (they share one database). But each enterprise company has its OWN database, and
// a migration must reach all of them or they drift (book lesson 19.6, and step 7's
// practice question 6). This script runs the same migrations, in order, against the
// shared database and every dedicated database, so none is ever left behind.
//
// Connection strings (OWNER role, used only for migrations — never the Worker's
// app_connector) come from .dev.vars or the environment:
//   DATABASE_URL             the shared database (required)
//   ENTERPRISE_DATABASE_URL  one dedicated enterprise database (optional)
// Add more ENTERPRISE*_DATABASE_URL lines as you onboard more dedicated companies.
//
// Each target is migrated the same way as scripts/migrate.mjs: unapplied files
// only, each in its own transaction, recorded in a _migrations ledger. Idempotent.
//
// Usage:  npm run migrate:all

import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import pg from "pg";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const migrationsDir = join(scriptDir, "..", "db", "migrations");

// Read KEY=VALUE pairs from .dev.vars, with real environment variables winning.
function loadDevVars() {
	const vars = {};
	try {
		const text = readFileSync(join(scriptDir, "..", ".dev.vars"), "utf8");
		for (const line of text.split(/\r?\n/)) {
			const match = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/);
			if (match) vars[match[1]] = match[2].replace(/^["']|["']$/g, "");
		}
	} catch {
		// no .dev.vars — rely on the environment
	}
	return { ...vars, ...process.env };
}

// Every *_DATABASE_URL we should migrate: the shared one plus any dedicated ones.
function tenantTargets(vars) {
	const targets = [];
	if (vars.DATABASE_URL) targets.push({ name: "shared (DATABASE_URL)", url: vars.DATABASE_URL });
	for (const [key, value] of Object.entries(vars)) {
		if (/_DATABASE_URL$/.test(key) && key !== "DATABASE_URL" && value) {
			targets.push({ name: `dedicated (${key})`, url: value });
		}
	}
	return targets;
}

function migrationFiles() {
	return readdirSync(migrationsDir)
		.filter((name) => name.endsWith(".sql"))
		.sort();
}

async function migrateOne(target, files) {
	console.log(`\n→ ${target.name}`);
	const client = new pg.Client({ connectionString: target.url, ssl: true });
	client.on("error", (err) => console.error("pg error:", err.message));
	await client.connect();
	try {
		await client.query(
			`CREATE TABLE IF NOT EXISTS _migrations (filename text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`,
		);
		const applied = new Set(
			(await client.query("SELECT filename FROM _migrations")).rows.map((r) => r.filename),
		);
		let count = 0;
		for (const file of files) {
			if (applied.has(file)) continue;
			const sql = readFileSync(join(migrationsDir, file), "utf8");
			process.stdout.write(`  applying ${file} ... `);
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
		console.log(count === 0 ? "  already up to date" : `  applied ${count} migration(s)`);
	} finally {
		await client.end();
	}
}

const vars = loadDevVars();
const targets = tenantTargets(vars);
if (targets.length === 0) {
	console.error("No *_DATABASE_URL found in .dev.vars or the environment.");
	process.exit(1);
}

const files = migrationFiles();
console.log(`Migrating ${targets.length} tenant database(s) with ${files.length} migration file(s).`);
for (const target of targets) {
	await migrateOne(target, files);
}
console.log("\nAll tenant databases are up to date.");
