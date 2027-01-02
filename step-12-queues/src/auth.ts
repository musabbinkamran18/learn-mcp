import { betterAuth } from "better-auth";
import { kyselyAdapter } from "@better-auth/kysely-adapter";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import {
	Kysely,
	DummyDriver,
	SqliteAdapter,
	SqliteIntrospector,
	SqliteQueryCompiler,
} from "kysely";
import { D1Dialect } from "kysely-d1";

export interface AuthEnv {
	DB: D1Database;
	BETTER_AUTH_SECRET: string;
	BETTER_AUTH_URL: string;
}

export type Auth = ReturnType<typeof createAuth>;

// Lazily created once per Worker isolate. Re-created if BETTER_AUTH_URL
// changes (e.g. after a secret update without a full redeploy).
let _auth: Auth | undefined;
let _authUrl: string | undefined;

export function getAuth(env: AuthEnv): Auth {
	if (!_auth || _authUrl !== env.BETTER_AUTH_URL) {
		_auth = createAuth(env);
		_authUrl = env.BETTER_AUTH_URL;
	}
	return _auth;
}

function createAuth(env: AuthEnv) {
	const db = new Kysely({ dialect: new D1Dialect({ database: env.DB }) });

	return betterAuth({
		baseURL: env.BETTER_AUTH_URL,
		secret: env.BETTER_AUTH_SECRET,
		database: kyselyAdapter(db, { type: "sqlite" }),

		emailAndPassword: { enabled: true },

		plugins: [
			// jwt() makes the OAuth access token a signed JWT so we can verify it
			// without a DB round-trip. definePayload adds no extra claims here —
			// userId comes from "sub" and org+role are always looked up fresh.
			jwt(),

			// mcp() turns this server into the OAuth authorization server for the
			// MCP resource. Claude and ChatGPT discover it via the 401 challenge
			// and the /.well-known/oauth-protected-resource metadata endpoint.
			mcp({
				resource: `${env.BETTER_AUTH_URL}/mcp`,
				loginPage: "/sign-in",
				consentPage: "/consent",
			}),

			// cimd() supports Client ID Metadata Documents (the preferred way in
			// the 2026-07-28 spec for clients to identify themselves without DCR).
			cimd({
				// Accepts RequestInfo | URL per ClientMetadataResourceFetch type.
				// redirect: "error" prevents open-redirect during client discovery.
				fetchClientMetadataResource: (input, init) =>
					fetch(input as Parameters<typeof fetch>[0], { ...init, redirect: "error" }),
				metadataProfile: "mcp-2026-07-28",
			}),

			// organization() gives every user a company with a role (member/admin).
			// Steps 5+ scope all business data to the organization.
			organization(),
		],

		databaseHooks: {
			user: {
				create: {
					// Auto-create a personal company for every new user and make them
					// its admin. This runs once after sign-up so there is always at
					// least one organization when the user's first token is issued.
					after: async (user, ctx) => {
						if (!ctx) return;
						const now = new Date();
						// Don't pass `id` — the adapter generates it and returns the
						// created record. Using our own id would be ignored and the
						// member FK would point to the wrong (discarded) value.
						const org = (await ctx.context.adapter.create({
							model: "organization",
							data: {
								name: `${user.name ?? user.email}'s Company`,
								slug: user.id,
								createdAt: now,
								metadata: null,
							},
						})) as { id: string };
						await ctx.context.adapter.create({
							model: "member",
							data: {
								userId: user.id,
								organizationId: org.id,
								role: "admin",
								createdAt: now,
							},
						});
					},
				},
			},

			session: {
				create: {
					// Set the new session's activeOrganizationId so the JWT plugin
					// (and any OIDC flow) can include it in the token payload.
					after: async (session, ctx) => {
						if (!ctx || !session.userId) return;
						const member = (await ctx.context.adapter.findOne({
							model: "member",
							where: [{ field: "userId", value: session.userId }],
						})) as { organizationId: string } | null;
						if (member?.organizationId) {
							await ctx.context.adapter.update({
								model: "session",
								where: [{ field: "id", value: session.id }],
								update: { activeOrganizationId: member.organizationId },
							});
						}
					},
				},
			},
		},
	});
}

// Stub used only by `npx auth generate` to introspect plugins and generate the
// DB schema. Uses Kysely's DummyDriver so no real DB connection is opened.
// The real instance is created per Worker isolate via getAuth(env).
export const auth = (() => {
	const stubKy = new Kysely({
		dialect: {
			createAdapter: () => new SqliteAdapter(),
			createDriver: () => new DummyDriver(),
			createIntrospector: (db) => new SqliteIntrospector(db),
			createQueryCompiler: () => new SqliteQueryCompiler(),
		},
	});
	return betterAuth({
		baseURL: "http://localhost:5173",
		secret: "stub-32-chars-for-schema-generation!",
		// Pass { db, type } directly so the CLI's createKyselyAdapter can extract
		// the Kysely instance. kyselyAdapter() returns a function, which the CLI
		// can't introspect; { db, type } hits the "db in db" branch instead.
		database: { db: stubKy, type: "sqlite" as const } as Parameters<typeof betterAuth>[0]["database"],
		emailAndPassword: { enabled: true },
		plugins: [jwt(), mcp({ resource: "http://localhost:5173/mcp", loginPage: "/sign-in", consentPage: "/consent" }), cimd({ fetchClientMetadataResource: (input, init) => fetch(input as Parameters<typeof fetch>[0], init), metadataProfile: "mcp-2026-07-28" }), organization()],
	});
})();

// Looks up the organization membership for a user. Used in every MCP request
// to get the current orgId and role after JWT verification.
export async function getMembership(
	db: D1Database,
	userId: string,
): Promise<{ organizationId: string; role: string } | null> {
	const row = await db
		.prepare("SELECT organizationId, role FROM member WHERE userId = ? LIMIT 1")
		.bind(userId)
		.first<{ organizationId: string; role: string }>();
	return row ?? null;
}

// Looks up a user's CURRENT role in a SPECIFIC company. Background work (the queue
// consumer, step 12) uses this to re-check, right before it writes, that the user
// who started the import is still a member of the company named in the message's
// envelope — because the import can run long after the request, by which time the
// user may have been removed or moved (book lesson 18.12). Returns null if the
// user is no longer a member of that company.
export async function getMembershipInOrg(
	db: D1Database,
	userId: string,
	orgId: string,
): Promise<{ role: string } | null> {
	const row = await db
		.prepare("SELECT role FROM member WHERE userId = ? AND organizationId = ? LIMIT 1")
		.bind(userId, orgId)
		.first<{ role: string }>();
	return row ?? null;
}
