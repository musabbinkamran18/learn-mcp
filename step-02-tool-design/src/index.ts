import { AsyncLocalStorage } from "node:async_hooks";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

interface Env {
	NOTES: KVNamespace;
}

type Note = {
	id: string;
	text: string;
	createdAt: string;
};

// Keys are "note:<base36-timestamp>-<random>" so list() returns them in
// chronological order and we can reverse for newest-first without a secondary index.
const KV_PREFIX = "note:";

function noteKey(id: string): string {
	return `${KV_PREFIX}${id}`;
}

function generateId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

// AsyncLocalStorage lets createServer (called by the module-level handler)
// read the per-request env without being passed it as an argument.
// This keeps the handler at module level (same as Step 1) while still
// giving each request its own KV binding.
const envStorage = new AsyncLocalStorage<Env>();

function createServer(): McpServer {
	// envStorage.getStore() is always defined here because every fetch call
	// runs createServer inside envStorage.run(env, ...).
	const env = envStorage.getStore()!;

	const server = new McpServer({
		name: "learn-mcp-step-02",
		version: "0.2.0",
	});

	// --- list_notes -------------------------------------------------------
	// readOnlyHint: true  → host knows this call changes nothing, so it can
	//                        skip confirmation prompts.
	// openWorldHint: false → all data lives inside this server (Workers KV),
	//                        no external APIs are called.
	server.registerTool(
		"list_notes",
		{
			description:
				"List account notes for Stockroom sales reps. Use this when the user wants to see, browse or review their notes. Returns a page of notes with a cursor for the next page. Use get_note to read the full text of a single note.",
			inputSchema: z.object({
				limit: z
					.number()
					.int()
					.min(1)
					.max(50)
					.default(20)
					.describe("Number of notes to return (1–50). Defaults to 20."),
				cursor: z
					.string()
					.optional()
					.describe(
						"Pagination cursor from a previous list_notes call. Omit to start from the beginning.",
					),
				sort: z
					.enum(["newest", "oldest"])
					.default("newest")
					.describe("Sort order: 'newest' (default) shows the most recent notes first."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ limit, cursor, sort }) => {
			const result = await env.NOTES.list({ prefix: KV_PREFIX });
			let keys = result.keys.map((k) => k.name);
			if (sort === "newest") keys = keys.reverse();

			// cursor is the numeric offset as a string so pagination survives
			// across different sort orders on the same key list.
			const offset = cursor ? parseInt(cursor, 10) : 0;
			const page = keys.slice(offset, offset + limit);
			const nextCursor =
				offset + limit < keys.length ? String(offset + limit) : undefined;

			const notes: Note[] = [];
			for (const key of page) {
				const raw = await env.NOTES.get(key);
				if (raw) notes.push(JSON.parse(raw) as Note);
			}

			const text =
				notes.length === 0
					? "No notes found."
					: `${notes.length} note${notes.length === 1 ? "" : "s"}:\n\n` +
						notes
							.map((n) => `[${n.id}] ${n.createdAt.slice(0, 10)} — ${n.text}`)
							.join("\n");

			return {
				content: [{ type: "text" as const, text }],
				structuredContent: {
					notes,
					nextCursor,
					total_returned: notes.length,
				},
			};
		},
	);

	// --- get_note ---------------------------------------------------------
	server.registerTool(
		"get_note",
		{
			description:
				"Get the full text of a single account note by its ID. Use this when the user asks about a specific note or when list_notes returned an ID to look up. For browsing, use list_notes first.",
			inputSchema: z.object({
				id: z
					.string()
					.min(1)
					.describe("The note ID returned by list_notes or create_note."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ id }) => {
			const raw = await env.NOTES.get(noteKey(id));
			if (!raw) {
				return {
					content: [
						{
							type: "text" as const,
							text: `No note found with ID "${id}". Use list_notes to see the available note IDs.`,
						},
					],
					isError: true,
				};
			}
			const note = JSON.parse(raw) as Note;
			return {
				content: [
					{
						type: "text" as const,
						text: `Note ${note.id} (${note.createdAt.slice(0, 10)}): ${note.text}`,
					},
				],
				structuredContent: { note },
			};
		},
	);

	// --- create_note ------------------------------------------------------
	server.registerTool(
		"create_note",
		{
			description:
				"Create a new account note for a Stockroom sales rep. Use this when the user wants to record or save something, such as a call log, a follow-up reminder or a meeting summary. The note is stored permanently in Workers KV.",
			inputSchema: z.object({
				text: z
					.string()
					.min(1)
					.max(500)
					.describe(
						"The note text to save (1–500 characters). Be specific: include names, dates and next steps.",
					),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ text }) => {
			const id = generateId();
			const note: Note = { id, text, createdAt: new Date().toISOString() };
			await env.NOTES.put(noteKey(id), JSON.stringify(note));
			return {
				content: [
					{
						type: "text" as const,
						text: `Note saved (ID: ${id}): ${text}`,
					},
				],
				structuredContent: { note },
			};
		},
	);

	// --- delete_note ------------------------------------------------------
	// destructiveHint: true → host can show a confirmation prompt before calling.
	server.registerTool(
		"delete_note",
		{
			description:
				"Permanently delete an account note by its ID. Use this only when the user explicitly asks to delete or remove a specific note. This action cannot be undone. Use list_notes to find the right ID before deleting.",
			inputSchema: z.object({
				id: z
					.string()
					.min(1)
					.describe(
						"The note ID to delete, as returned by list_notes or create_note.",
					),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ id }) => {
			const raw = await env.NOTES.get(noteKey(id));
			if (!raw) {
				return {
					content: [
						{
							type: "text" as const,
							text: `No note found with ID "${id}". Use list_notes to see the available note IDs.`,
						},
					],
					isError: true,
				};
			}
			await env.NOTES.delete(noteKey(id));
			return {
				content: [
					{
						type: "text" as const,
						text: `Note "${id}" deleted.`,
					},
				],
				structuredContent: { deleted: true, id },
			};
		},
	);

	return server;
}

// Handler created once at module level. createServer is called fresh for every
// request (via envStorage.run), so KV env is per-request and no state leaks.
const handler = createMcpHandler(createServer);

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		// Wrap the handler in AsyncLocalStorage so createServer can read this
		// request's env.NOTES without being passed it as an argument.
		return envStorage.run(env, () => handler(request, env, ctx));
	},
} satisfies ExportedHandler<Env>;
