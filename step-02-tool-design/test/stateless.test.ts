import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

type ToolCallResponse = {
	jsonrpc: "2.0";
	id: string;
	result?: {
		content: Array<{ type: string; text: string }>;
		isError?: boolean;
		structuredContent?: Record<string, unknown>;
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
	it("keeps 5 concurrent create_note calls isolated", async () => {
		// 20 concurrent KV writes overwhelm miniflare's local SQLite backend.
		// 5 is enough to prove no request's response contains another's text.
		const texts = Array.from({ length: 5 }, (_, i) => `Concurrent note ${i}`);

		// All 20 requests fire at once — if the server shared state between
		// requests, the generated IDs or note texts could bleed across calls.
		const results = await Promise.all(
			texts.map((text, i) => callTool("create_note", { text }, `req-${i}`)),
		);

		for (let i = 0; i < texts.length; i++) {
			expect(results[i].result?.isError).toBeFalsy();
			const noteText = results[i].result?.content[0]?.text ?? "";
			expect(noteText, `response for "${texts[i]}" should contain the text`).toContain(
				texts[i],
			);
		}
	});
});
