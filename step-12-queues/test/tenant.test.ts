import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { resolveTenant, isAdmin } from "../src/tenant.ts";

// Membership and role are read fresh from D1 on every request (book lesson 18.14),
// so a removed member or a demoted admin loses access on their next call. These
// tests seed the Better Auth tables in miniflare's D1 and resolve the tenant
// directly. The Better Auth schema is applied by test/setup.ts.

const db = (env as unknown as { DB: D1Database }).DB;

// Seed a user, a company and a membership, so getMembership's SELECT has a row
// and the organization/user foreign keys are satisfied.
async function seedMember(opts: { orgId: string; role: string }): Promise<string> {
	const userId = `u-${crypto.randomUUID()}`;
	const now = new Date().toISOString();
	await db
		.prepare(
			`INSERT OR IGNORE INTO organization (id, name, slug, createdAt, metadata)
			 VALUES (?, ?, ?, ?, NULL)`,
		)
		.bind(opts.orgId, `${opts.orgId} Inc`, `slug-${opts.orgId}`, now)
		.run();
	await db
		.prepare(
			`INSERT INTO user (id, name, email, emailVerified, createdAt, updatedAt)
			 VALUES (?, ?, ?, 1, ?, ?)`,
		)
		.bind(userId, "Test User", `${userId}@test.local`, now, now)
		.run();
	await db
		.prepare(
			`INSERT INTO member (id, organizationId, userId, role, createdAt)
			 VALUES (?, ?, ?, ?, ?)`,
		)
		.bind(crypto.randomUUID(), opts.orgId, userId, opts.role, now)
		.run();
	return userId;
}

describe("resolveTenant: the company and role come from the live database", () => {
	it("resolves orgId, role and tier for a current member", async () => {
		const userId = await seedMember({ orgId: "org-current", role: "admin" });
		const ctx = await resolveTenant(env as never, userId);
		expect(ctx).not.toBeNull();
		expect(ctx!.orgId).toBe("org-current");
		expect(ctx!.userId).toBe(userId);
		expect(ctx!.role).toBe("admin");
		expect(ctx!.tier).toBe("shared");
		expect(isAdmin(ctx!)).toBe(true);
	});

	it("refuses a removed member (no membership resolves to null)", async () => {
		const userId = await seedMember({ orgId: "org-removed", role: "admin" });
		// The admin removes them from the company between requests.
		await db.prepare("DELETE FROM member WHERE userId = ?").bind(userId).run();
		const ctx = await resolveTenant(env as never, userId);
		expect(ctx).toBeNull();
	});

	it("reflects a demotion on the next call (admin -> member)", async () => {
		const userId = await seedMember({ orgId: "org-demoted", role: "admin" });
		// The admin demotes them to member between requests.
		await db
			.prepare("UPDATE member SET role = 'member' WHERE userId = ?")
			.bind(userId)
			.run();
		const ctx = await resolveTenant(env as never, userId);
		expect(ctx).not.toBeNull();
		expect(ctx!.role).toBe("member");
		// An admin-only tool would now refuse this caller.
		expect(isAdmin(ctx!)).toBe(false);
	});

	it("defaults a company with no registry row to the shared tier", async () => {
		const userId = await seedMember({ orgId: "org-plain", role: "member" });
		const ctx = await resolveTenant(env as never, userId);
		expect(ctx!.tier).toBe("shared");
		expect(ctx!.hyperdriveBinding).toBe("HYPERDRIVE");
	});

	it("routes an enterprise company to its own database binding", async () => {
		const userId = await seedMember({ orgId: "org-enterprise", role: "admin" });
		await db
			.prepare(
				"INSERT INTO tenant (orgId, tier, hyperdriveBinding) VALUES (?, 'enterprise', 'HYPERDRIVE_ENTERPRISE')",
			)
			.bind("org-enterprise")
			.run();
		const ctx = await resolveTenant(env as never, userId);
		expect(ctx!.tier).toBe("enterprise");
		expect(ctx!.hyperdriveBinding).toBe("HYPERDRIVE_ENTERPRISE");
	});
});
