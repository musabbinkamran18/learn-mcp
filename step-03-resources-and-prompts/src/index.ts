import { AsyncLocalStorage } from "node:async_hooks";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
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
const envStorage = new AsyncLocalStorage<Env>();

function createServer(): McpServer {
	const env = envStorage.getStore()!;

	const server = new McpServer({
		name: "learn-mcp-step-03",
		version: "0.3.0",
	});

	// ---- Resources -------------------------------------------------------
	// Expose each note as note://{id}.
	//
	// Who controls this: the host app or the user — not the model. The user
	// attaches a note to the conversation from Claude's resource panel; the
	// model never reads resources on its own.
	//
	// The list callback returns every note URI for resources/list.
	// The read callback returns the note's text for resources/read.
	server.registerResource(
		"note",
		new ResourceTemplate("note://{id}", {
			list: async () => {
				const result = await env.NOTES.list({ prefix: KV_PREFIX });
				return {
					resources: result.keys.map((k) => {
						const id = k.name.slice(KV_PREFIX.length);
						return {
							uri: `note://${id}`,
							name: id,
							mimeType: "text/plain",
						};
					}),
				};
			},
		}),
		{
			title: "Account note",
			description:
				"A single Stockroom account note. Attach it to your conversation to let the model read it without calling a tool.",
			mimeType: "text/plain",
		},
		async (uri, variables) => {
			const id = variables["id"] as string;
			const raw = await env.NOTES.get(noteKey(id));
			if (!raw) {
				throw new Error(`Note "${id}" not found.`);
			}
			const note = JSON.parse(raw) as Note;
			return {
				contents: [
					{
						uri: uri.href,
						text: `[${note.id}] ${note.createdAt.slice(0, 10)}\n\n${note.text}`,
						mimeType: "text/plain",
					},
				],
			};
		},
	);

	// ---- Prompt ----------------------------------------------------------
	// summarize_notes: the user picks this from a slash menu.
	// It returns messages the client puts into the chat; the model then does
	// the work (calls list_notes, reads resources, writes the summary).
	//
	// Why not a skill? A skill (step 10) is loaded by the model when it decides
	// it needs it. A prompt is chosen by the user to start a task. Prompts are
	// rarely used today because skills are more flexible and work better across
	// clients — but this step keeps one prompt so you can see how the primitive works.
	server.registerPrompt(
		"summarize_notes",
		{
			title: "Summarize my notes",
			description:
				"Start a summary of your Stockroom account notes. Pick this from the slash menu to get a quick review of recent call logs and next steps.",
			argsSchema: z.object({
				tag: z
					.string()
					.optional()
					.describe(
						"Optional keyword to focus on (e.g. 'pricing', 'demo', 'Karachi').",
					),
			}),
		},
		({ tag }) => {
			const focus = tag ? ` Focus on notes that mention "${tag}".` : "";
			return {
				messages: [
					{
						role: "user" as const,
						content: {
							type: "text" as const,
							text:
								`Use the list_notes tool to fetch my recent Stockroom account notes, ` +
								`then write a brief summary (3–5 bullet points) of the key follow-ups and next steps.${focus} ` +
								`Cite each relevant note's ID in brackets.`,
						},
					},
				],
			};
		},
	);

	// ---- Tools -----------------------------------------------------------

	// --- list_notes -------------------------------------------------------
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
			// Tell any open subscriptions/listen stream that the resource list changed.
			// Clients with the stream open will refresh their resource panel automatically.
			handler.notify.resourcesChanged();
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
			// Notify open subscriptions/listen streams that a resource was removed.
			handler.notify.resourcesChanged();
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
//
// handler.notify is the publish-side facade over the subscriptions/listen bus.
// Calling handler.notify.resourcesChanged() inside a tool callback is safe
// because the closures only execute at request time, after this line runs.
const handler = createMcpHandler(createServer);

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		return envStorage.run(env, () => handler(request, env, ctx));
	},
} satisfies ExportedHandler<Env>;
