/**
 * BAD TOOL DESIGN — do not ship this.
 *
 * This file exists for comparison. See the good design in src/index.ts.
 *
 * ---
 * COMPARISON: bad vs. good tool design
 *
 * | Problem in bad version          | Good version fix                              |
 * |----------------------------------|-----------------------------------------------|
 * | Name "manage" tells the model    | Separate tools with verb+noun names:          |
 * |   nothing about what it does     |   list_notes, get_note, create_note,           |
 * |                                  |   delete_note — match how users talk           |
 * |                                  |                                                |
 * | Description "does stuff with     | Each tool describes exactly when to call it,  |
 * |   notes" gives no guidance on    |   e.g. "Use this when the user wants to        |
 * |   when to call it                |   record or save something"                    |
 * |                                  |                                                |
 * | action: z.string() accepts any   | Separate tools = no action field at all.      |
 * |   value; "list", "List", "LIST", |   Model can't send a wrong action string.      |
 * |   "show" all reach the handler   |                                                |
 * |   before the switch fails        |                                                |
 * |                                  |                                                |
 * | No text length limit: model can  | text: z.string().min(1).max(500) — invalid     |
 * |   send 50 000 characters         |   values fail before the handler runs          |
 * |                                  |                                                |
 * | No annotations: host can't tell  | readOnlyHint and destructiveHint let hosts     |
 * |   a list call from a delete, so  |   ask "are you sure?" for deletes and skip     |
 * |   it treats both as unsafe       |   confirmation for read-only calls             |
 * |                                  |                                                |
 * | Errors thrown as exceptions:     | isError: true + text the model can act on:    |
 * |   model sees "tool call failed"  |   "No note found with ID '…'. Use list_notes  |
 * |   with no path forward           |   to see the available note IDs."              |
 * |                                  |                                                |
 * | Returns raw KV JSON: model and   | structuredContent object + short text summary  |
 * |   UI can't agree on the shape    |   — both get what they need in one call        |
 * |                                  |                                                |
 * | One tool for all actions: host   | One tool per action: each has its own schema   |
 * |   applies one set of permissions |   and annotations, so a read-only list and a   |
 * |   to list AND delete             |   destructive delete are treated differently   |
 */

import { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// A bad version of the notes tool: vague name, loose schema, one action string
// for everything, no annotations, errors thrown instead of returned.
export function addBadNotesTool(server: McpServer, kv: KVNamespace): void {
	server.registerTool(
		// BAD: vague name — "manage" doesn't say what it does or when to call it.
		// claude.ai searches tool names for the user's words; "manage" matches nothing.
		"manage",
		{
			// BAD: description says nothing useful. The model has no signal for
			// when to pick this tool over another.
			description: "Does stuff with notes.",
			inputSchema: z.object({
				// BAD: free string — the model must guess legal values.
				// "list", "List", "LIST", "show", "get all" all reach the handler
				// before the switch fails at runtime.
				action: z.string().describe("What to do"),
				// BAD: no length limit — model can send a 50 000-character note.
				data: z.string().optional().describe("Data"),
			}),
			// BAD: no annotations — host can't distinguish a read from a delete.
		},
		async ({ action, data }) => {
			// BAD: errors thrown — the model sees "tool call failed" with no path forward.
			if (action === "list") {
				const result = await kv.list({ prefix: "note:" });
				// BAD: returns raw internal JSON — no contract, no text summary.
				return {
					content: [
						{ type: "text" as const, text: JSON.stringify(result) },
					],
				};
			}
			if (action === "create") {
				if (!data) throw new Error("missing data");
				const id = Date.now().toString();
				await kv.put(`note:${id}`, data);
				return { content: [{ type: "text" as const, text: id }] };
			}
			if (action === "delete") {
				if (!data) throw new Error("missing id");
				// BAD: no check whether the note exists — silent failure on a wrong ID.
				await kv.delete(`note:${data}`);
				return { content: [{ type: "text" as const, text: "done" }] };
			}
			// BAD: unhandled action reaches here and throws an opaque error.
			throw new Error(`unknown action: ${action}`);
		},
	);
}
