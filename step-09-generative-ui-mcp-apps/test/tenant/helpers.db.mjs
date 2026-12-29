// Unit tests for the tenant helpers (book lessons 18.10, 18.12).
//
// Pure functions, so these run under node --test with no database. They prove the
// helpers name everything with the company prefix, and a source scan proves no
// tool takes a company or user id as input (the company comes only from the token).
//
// Named *.db.mjs so the Workers-runtime runner (vp test) ignores it; run via the
// test:db script.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
	tenantKey,
	tenantObjectName,
	tenantEnvelope,
	isAdmin,
} from "../../src/tenant.ts";

const ctx = {
	orgId: "org-A",
	userId: "user-1",
	role: "admin",
	tier: "shared",
	hyperdriveBinding: "HYPERDRIVE",
};

test("tenantKey prefixes every key with the company", () => {
	assert.equal(tenantKey(ctx, "settings"), "org:org-A:settings");
	assert.equal(tenantKey(ctx, "cache", "orders"), "org:org-A:cache:orders");
});

test("two companies never share a key", () => {
	const a = tenantKey({ orgId: "org-A" }, "settings");
	const b = tenantKey({ orgId: "org-B" }, "settings");
	assert.notEqual(a, b);
});

test("tenantObjectName scopes a Durable Object to company and user", () => {
	assert.equal(tenantObjectName(ctx), "org:org-A:user:user-1");
	assert.equal(tenantObjectName(ctx, "org"), "org:org-A");
});

test("tenantEnvelope carries company, user and request id", () => {
	assert.deepEqual(tenantEnvelope(ctx, "req-9"), {
		orgId: "org-A",
		userId: "user-1",
		requestId: "req-9",
	});
});

test("isAdmin: role decides what a call may do", () => {
	assert.equal(isAdmin({ role: "admin" }), true);
	assert.equal(isAdmin({ role: "member" }), false);
});

// The company comes ONLY from the verified token: no tool, resource or prompt may
// declare a company or user id as an input field. Scan the source for any Zod field
// named like an org/company/user/tenant id — there must be none.
test("no tool accepts a company or user id as input", () => {
	const here = dirname(fileURLToPath(import.meta.url));
	const src = readFileSync(join(here, "..", "..", "src", "index.ts"), "utf8");
	const idField = /\b(orgId|userId|companyId|organizationId|tenantId)\s*:\s*z\./g;
	const hits = src.match(idField) ?? [];
	assert.deepEqual(
		hits,
		[],
		`Found tool input field(s) naming a company/user id: ${hits.join(", ")}`,
	);
});
