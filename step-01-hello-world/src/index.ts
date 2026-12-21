import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { z } from "zod";

function createServer(): McpServer {
	const server = new McpServer({
		name: "learn-mcp-step-01",
		version: "0.1.0",
	});

	server.registerTool(
		"greet",
		{
			description:
				"Return a friendly greeting. Use this when the user wants to say hello or introduce themselves or someone else.",
			inputSchema: z.object({
				name: z.string().describe("The name of the person to greet"),
			}),
		},
		async ({ name }) => ({
			content: [
				{
					type: "text" as const,
					text: `Hello, ${name}! Welcome to Stockroom's assistant.`,
				},
			],
		}),
	);

	server.registerTool(
		"get_time",
		{
			description:
				"Return the current date and time. Use this when the user asks what time or date it is, optionally in a specific timezone.",
			inputSchema: z.object({
				timezone: z
					.string()
					.optional()
					.describe(
						"IANA timezone name (e.g. 'America/New_York', 'Asia/Karachi', 'Europe/London'). Omit for UTC.",
					),
			}),
		},
		async ({ timezone }) => {
			const tz = timezone ?? "UTC";
			const now = new Date().toLocaleString("en-US", {
				timeZone: tz,
				dateStyle: "full",
				timeStyle: "long",
			});
			return {
				content: [
					{
						type: "text" as const,
						text: `The current time in ${tz} is ${now}.`,
					},
				],
			};
		},
	);

	return server;
}

// Handler created once at module level. createServer is called fresh for every request,
// so no request state can leak between concurrent calls.
const handler = createMcpHandler(createServer);

export default {
	fetch(request: Request, env: unknown, ctx: ExecutionContext): Promise<Response> {
		return handler(request, env, ctx);
	},
} satisfies ExportedHandler;
