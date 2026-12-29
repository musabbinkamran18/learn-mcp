import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { resolveTenant } from "../../src/tenant.ts";

// Cross-tenant membership-plane suite: a caller can only ever reach the company
// they are a current member of. The company comes from the token's membership, not
// from any input, so there is nothing to pass that would reach another company
// (book lessons 18.10, 18.14). Runs in the Worker runtime against miniflare's D1,
// whose schema is applied by test/setup.ts.

const db = (env as unknown as { DB: D1Database }).DB;

async function seedOrg(orgId: string): Promise<void> {
	const now = new Date().toISOString();
	await db
		.prepare(
			"INSERT OR IGNORE INTO organization (id, name, slug, createdAt, metadata) VALUES (?, ?, ?, ?, NULL)",
		)
		.bind(orgId, `${orgId} Inc`, `slug-${orgId}`, now)
		.run();
}

async function seedUserInOrg(orgId: string, role: string): Promise<string> {
	const userId = `u-${crypto.randomUUID()}`;
	const now = new Date().toISOString();
	await seedOrg(orgId);
	await db
		.prepare(
			"INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt) VALUES (?, ?, ?, 1, ?, ?)",
		)
		.bind(userId, "User", `${userId}@test.local`, now, now)
		.run();
	await db
		.prepare(
			"INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?, ?, ?, ?, ?)",
		)
		.bind(crypto.randomUUID(), orgId, userId, role, now)
		.run();
	return userId;
}

describe("cross-tenant: a caller cannot reach a company they don't belong to", () => {
	it("resolves only the user's own company, never another's", async () => {
		// Two companies exist; the user belongs only to company A.
		await seedOrg("xt-company-b");
		const userId = await seedUserInOrg("xt-company-a", "admin");

		const ctx = await resolveTenant(env as never, userId);
		expect(ctx).not.toBeNull();
		// There is no input that could steer this to company B.
		expect(ctx!.orgId).toBe("xt-company-a");

		// And the user genuinely has no membership in company B.
		const inB = await db
			.prepare("SELECT 1 FROM member WHERE userId = ? AND organizationId = ?")
			.bind(userId, "xt-company-b")
			.first();
		expect(inB).toBeNull();
	});

	it("denies a removed member on the next call", async () => {
		const userId = await seedUserInOrg("xt-removed", "admin");
		// The admin removes them from the company.
		await db.prepare("DELETE FROM member WHERE userId = ?").bind(userId).run();
		const ctx = await resolveTenant(env as never, userId);
		expect(ctx).toBeNull();
	});
});
