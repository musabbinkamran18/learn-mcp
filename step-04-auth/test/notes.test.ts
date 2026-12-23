import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

// Step 04 adds OAuth auth. All /mcp requests now require a valid Bearer token
// issued by Better Auth's OAuth server. These tests verify the auth wall,
// discovery metadata, and HTML pages — the security guarantees that matter most
// for a remotely deployed MCP server. Full tool flows are tested live in Claude.

async function get(path: string): Promise<Response> {
	return exports.default.fetch(
		new Request(`https://worker.test${path}`, { method: "GET" }),
	);
}

async function post(path: string, body: unknown, headers?: Record<string, string>): Promise<Response> {
	return exports.default.fetch(
		new Request(`https://worker.test${path}`, {
			method: "POST",
			headers: { "Content-Type": "application/json", ...headers },
			body: JSON.stringify(body),
		}),
	);
}

describe("auth protection", () => {
	it("returns 401 for POST /mcp without a Bearer token", async () => {
		const res = await post("/mcp", {
			jsonrpc: "2.0",
			method: "tools/call",
			params: { name: "list_notes", arguments: {} },
			id: "1",
		});
		expect(res.status).toBe(401);
	});

	it("WWW-Authenticate header on 401 names the resource metadata URL", async () => {
		const res = await post("/mcp", {
			jsonrpc: "2.0",
			method: "tools/list",
			params: {},
			id: "2",
		});
		expect(res.status).toBe(401);
		const header = res.headers.get("WWW-Authenticate") ?? "";
		// RFC 9728: the challenge must include resource_metadata pointing to the
		// server's /.well-known/oauth-protected-resource document (no basePath suffix).
		expect(header).toMatch(/resource_metadata/i);
		expect(header).toMatch(/\.well-known\/oauth-protected-resource"/i);
	});

	it("returns 401 for GET /mcp without a Bearer token", async () => {
		const res = await get("/mcp");
		expect(res.status).toBe(401);
	});

	it("returns 401 for a fake Bearer token on POST /mcp", async () => {
		const res = await post(
			"/mcp",
			{ jsonrpc: "2.0", method: "tools/list", params: {}, id: "3" },
			{ Authorization: "Bearer obviously-not-a-real-jwt" },
		);
		expect(res.status).toBe(401);
	});
});

describe("OAuth discovery", () => {
	it("GET /.well-known/oauth-protected-resource returns JSON with authorization_servers", async () => {
		const res = await get("/.well-known/oauth-protected-resource");
		expect(res.status).toBe(200);
		const json = (await res.json()) as Record<string, unknown>;
		expect(json).toHaveProperty("authorization_servers");
		expect(Array.isArray(json.authorization_servers)).toBe(true);
		expect((json.authorization_servers as string[]).length).toBeGreaterThan(0);
	});

	it("authorization server metadata is reachable at the URL listed in oauth-protected-resource", async () => {
		// Fetch the resource metadata to find the actual auth server URL.
		const prmRes = await get("/.well-known/oauth-protected-resource");
		const prm = (await prmRes.json()) as { authorization_servers: string[] };
		const authServerBase = prm.authorization_servers[0];
		expect(authServerBase).toBeTruthy();

		// Better Auth serves the discovery doc at the issuer-relative path.
		// Strip the origin the Worker knows and use a relative path so the
		// miniflare host (worker.test) is used in the fetch.
		const discoveryPath = new URL(
			`${authServerBase}/.well-known/oauth-authorization-server`,
		).pathname;
		const res = await get(discoveryPath);
		expect(res.status).toBe(200);
		const json = (await res.json()) as Record<string, unknown>;
		expect(json).toHaveProperty("issuer");
		expect(json).toHaveProperty("token_endpoint");
		expect(json).toHaveProperty("authorization_endpoint");
	});
});

describe("sign-in and sign-up pages", () => {
	it("GET /sign-in returns 200 HTML", async () => {
		const res = await get("/sign-in");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/html");
	});

	it("GET /sign-up returns 200 HTML", async () => {
		const res = await get("/sign-up");
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("text/html");
	});
});

describe("sign-up and sign-in API", () => {
	const testEmail = `test-${Date.now()}@example.com`;
	const testPassword = "TestPassword123!";

	it("POST /api/auth/sign-up/email creates a user", async () => {
		const res = await post("/api/auth/sign-up/email", {
			name: "Test User",
			email: testEmail,
			password: testPassword,
		});
		// Better Auth returns 200 on success (not 201)
		expect(res.status).toBeLessThan(400);
		const body = (await res.json()) as Record<string, unknown>;
		expect(body).toHaveProperty("user");
		const user = body.user as Record<string, unknown>;
		expect(user.email).toBe(testEmail);
	});

	it("POST /api/auth/sign-in/email returns user data for a known user", async () => {
		// Use the same user created in the previous test.
		const res = await post("/api/auth/sign-in/email", {
			email: testEmail,
			password: testPassword,
		});
		expect(res.status).toBeLessThan(400);
		const body = (await res.json()) as Record<string, unknown>;
		expect(body).toHaveProperty("user");
		// Better Auth email/password returns { user, token, redirect } not { user, session }
		expect((body.user as Record<string, unknown>).email).toBe(testEmail);
	});
});
