import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

type ToolCallResponse = {
	jsonrpc: "2.0";
	id: string;
	result?: {
		content: Array<{ type: string; text: string }>;
	};
	error?: { code: number; message: string };
};

async function callTool(
	toolName: string,
	args: Record<string, unknown>,
	requestId: string,
): Promise<ToolCallResponse> {
	const request = new Request("https://worker.test/mcp", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
		},
		body: JSON.stringify({
			jsonrpc: "2.0",
			method: "tools/call",
			params: { name: toolName, arguments: args },
			id: requestId,
		}),
	});

	const response = await exports.default.fetch(request);
	const contentType = response.headers.get("content-type") ?? "";
	const text = await response.text();

	if (contentType.includes("text/event-stream")) {
		for (const line of text.split("\n")) {
			if (line.startsWith("data:")) {
				return JSON.parse(line.slice(5).trim()) as ToolCallResponse;
			}
		}
		throw new Error("No data line found in SSE response");
	}

	return JSON.parse(text) as ToolCallResponse;
}

describe("stateless MCP server", () => {
	it("keeps 20 concurrent greet calls isolated", async () => {
		const names = Array.from({ length: 20 }, (_, i) => `TestUser${i}`);

		// All 20 requests fire concurrently — shared module-level state would cause
		// responses to bleed between requests.
		const results = await Promise.all(
			names.map((name, i) => callTool("greet", { name }, `req-${i}`)),
		);

		for (let i = 0; i < names.length; i++) {
			const text = results[i].result?.content[0]?.text ?? "";
			expect(text, `response for ${names[i]} should contain the name`).toContain(names[i]);
		}
	});
});
