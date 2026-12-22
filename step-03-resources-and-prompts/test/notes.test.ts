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

let _reqId = 0;

async function callTool(
	toolName: string,
	args: Record<string, unknown>,
): Promise<ToolCallResponse> {
	const requestId = `req-${++_reqId}`;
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

describe("notes toolset", () => {
	it("creates a note and retrieves it by ID", async () => {
		const createRes = await callTool("create_note", {
			text: "Called Ali at Karachi Foods, wants a price list on Friday",
		});
		expect(createRes.result?.isError).toBeFalsy();

		const note = createRes.result?.structuredContent?.note as {
			id: string;
			text: string;
			createdAt: string;
		};
		expect(note.id).toBeTruthy();
		expect(note.text).toContain("Ali");
		expect(note.createdAt).toMatch(/^\d{4}-/);

		const getRes = await callTool("get_note", { id: note.id });
		expect(getRes.result?.isError).toBeFalsy();
		const retrieved = getRes.result?.structuredContent?.note as { text: string };
		expect(retrieved.text).toBe(note.text);
	});

	it("lists notes and returns structured content", async () => {
		await callTool("create_note", { text: "List test note" });
		const listRes = await callTool("list_notes", {});
		expect(listRes.result?.isError).toBeFalsy();

		const structured = listRes.result?.structuredContent as {
			notes: unknown[];
			total_returned: number;
		};
		expect(structured.total_returned).toBeGreaterThan(0);
		expect(structured.notes.length).toBe(structured.total_returned);
	});

	it("returns isError when a note ID does not exist", async () => {
		const res = await callTool("get_note", { id: "does-not-exist" });
		expect(res.result?.isError).toBe(true);
		expect(res.result?.content[0]?.text).toContain("list_notes");
	});

	it("returns isError when deleting a note that does not exist", async () => {
		const res = await callTool("delete_note", { id: "does-not-exist" });
		expect(res.result?.isError).toBe(true);
		expect(res.result?.content[0]?.text).toContain("list_notes");
	});

	it("deletes a note and confirms it is gone", async () => {
		const createRes = await callTool("create_note", { text: "To be deleted" });
		const id = (
			createRes.result?.structuredContent?.note as { id: string }
		).id;

		const deleteRes = await callTool("delete_note", { id });
		expect(deleteRes.result?.isError).toBeFalsy();
		expect(deleteRes.result?.structuredContent?.deleted).toBe(true);

		// Confirm it's gone
		const getRes = await callTool("get_note", { id });
		expect(getRes.result?.isError).toBe(true);
	});

	it("paginates notes with limit and cursor", async () => {
		// Create 3 notes
		for (let i = 0; i < 3; i++) {
			await callTool("create_note", { text: `Pagination note ${i}` });
		}

		const page1 = await callTool("list_notes", { limit: 2 });
		const p1 = page1.result?.structuredContent as {
			notes: unknown[];
			nextCursor?: string;
		};
		expect(p1.notes.length).toBe(2);
		expect(p1.nextCursor).toBeTruthy();

		const page2 = await callTool("list_notes", {
			limit: 2,
			cursor: p1.nextCursor,
		});
		const p2 = page2.result?.structuredContent as { notes: unknown[] };
		expect(p2.notes.length).toBeGreaterThan(0);
	});
});
