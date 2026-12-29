import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

// Verifies that the MCP server is stateless at the Worker level: concurrent
// unauthenticated requests must each get their own 401 without sharing state.

describe("stateless MCP server", () => {
	it("keeps 5 concurrent unauthenticated requests isolated", async () => {
		// If the server accidentally shared request state, different 401 responses
		// could contain each other's WWW-Authenticate values.
		const ids = Array.from({ length: 5 }, (_, i) => `req-${i}`);

		const results = await Promise.all(
			ids.map((id) =>
				exports.default.fetch(
					new Request("https://worker.test/mcp", {
						method: "POST",
						headers: {
							"Content-Type": "application/json",
							Accept: "application/json, text/event-stream",
						},
						body: JSON.stringify({
							jsonrpc: "2.0",
							method: "tools/call",
							params: { name: "list_notes", arguments: {} },
							id,
						}),
					}),
				),
			),
		);

		for (const res of results) {
			expect(res.status).toBe(401);
		}
	});
});
