// The tenant module: the one place that resolves who a request is for.
//
// Every /mcp request is for exactly one company (a tenant). This module turns a
// verified token into a TenantContext { orgId, userId, role, tier } and hands it
// to every tool. Two rules the whole server rests on (book lessons 18.10, 18.14):
//
//   1. The company comes ONLY from the verified token. The user chose it when they
//      connected; no tool, resource or prompt takes a company or user id as input,
//      and there is no switch-company tool (reconnect to switch).
//   2. Membership and role are read fresh from the D1 auth database on EVERY
//      request, so a removed member or a demoted admin loses access on their next
//      call, not when their token finally expires.
//
// Membership decides *which* company's data a call may touch; role decides *what*
// the call may do there.

import type { DbEnv } from "./db.ts";
import { getMembership } from "./auth.ts";

// The isolation tier a company is on. Shared-tier companies live in the shared
// database behind row-level security; enterprise companies get their own database.
// Tools never see the tier — the tenant router (db layer) turns it into the right
// connection.
export type TenantTier = "shared" | "enterprise";

// Everything a handler needs to know about who a request is for. Resolved once per
// request and never taken from tool input. `hyperdriveBinding` names which
// Hyperdrive config in cloudflare.config.ts this company's queries use; the tenant
// router (db.ts) turns it into a connection. Tools never read tier or binding.
export type TenantContext = {
	orgId: string;
	userId: string;
	role: string; // "admin" | "member"
	tier: TenantTier;
	hyperdriveBinding: string;
};

// Carried by every background message, Workflow run, task and event (steps 12+).
// The handler re-checks orgId/userId before it touches data, because the work can
// run long after the request, by which time the user may have been removed.
export type TenantEnvelope = {
	orgId: string;
	userId: string;
	requestId: string;
};

// Resolve the tenant for a verified user. Returns null when the user is no longer a
// member of any company (a removed member), so the caller refuses the request.
export async function resolveTenant(
	env: DbEnv,
	userId: string,
): Promise<TenantContext | null> {
	const membership = await getMembership(env.DB, userId);
	if (!membership) return null;
	const { tier, hyperdriveBinding } = await lookupTenancy(
		env,
		membership.organizationId,
	);
	return {
		orgId: membership.organizationId,
		userId,
		role: membership.role,
		tier,
		hyperdriveBinding,
	};
}

// Look up a company's isolation tier and database binding in the D1 tenant
// registry. A company with no row is shared-tier on the shared Hyperdrive config
// (the default for every small distributor). An unknown tier is treated as shared,
// so a bad row can never route a company to the wrong database.
export async function lookupTenancy(
	env: DbEnv,
	orgId: string,
): Promise<{ tier: TenantTier; hyperdriveBinding: string }> {
	const row = await env.DB.prepare(
		"SELECT tier, hyperdriveBinding FROM tenant WHERE orgId = ? LIMIT 1",
	)
		.bind(orgId)
		.first<{ tier: string; hyperdriveBinding: string }>();
	if (!row || row.tier !== "enterprise") {
		return { tier: "shared", hyperdriveBinding: "HYPERDRIVE" };
	}
	return { tier: "enterprise", hyperdriveBinding: row.hyperdriveBinding };
}

// True when the caller may do admin-only things (settings, invites, removals).
// Role is the current role read this request, so a demotion takes effect at once.
export function isAdmin(ctx: Pick<TenantContext, "role">): boolean {
	return ctx.role === "admin";
}

// A KV key scoped to the company: org:<orgId>:<part>:<part>…
// Everything the server stores or caches is named with this so two companies can
// never share an entry (book lesson 18.12).
export function tenantKey(
	ctx: Pick<TenantContext, "orgId">,
	...parts: string[]
): string {
	return ["org", ctx.orgId, ...parts].join(":");
}

// A Durable Object name scoped to the company (step 11). Per-user state is
// org:<orgId>:user:<userId>; company-wide state is org:<orgId>. Built from the
// verified ids, never from tool input.
export function tenantObjectName(
	ctx: Pick<TenantContext, "orgId" | "userId">,
	scope: "user" | "org" = "user",
): string {
	return scope === "org" ? `org:${ctx.orgId}` : `org:${ctx.orgId}:user:${ctx.userId}`;
}

// The envelope to attach to background work. requestId ties the work back to the
// request that started it, for the audit log.
export function tenantEnvelope(
	ctx: TenantContext,
	requestId: string,
): TenantEnvelope {
	return { orgId: ctx.orgId, userId: ctx.userId, requestId };
}
