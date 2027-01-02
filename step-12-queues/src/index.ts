import { AsyncLocalStorage } from "node:async_hooks";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { registerAppResource, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { getAuth } from "./auth.ts";
import { forTenantCtx, type DbEnv } from "./db.ts";
import { resolveTenant, isAdmin, tenantKey, tenantObjectName, tenantEnvelope, type TenantContext } from "./tenant.ts";
import {
	SCHEMA,
	BUSINESS_QUESTIONS,
	QUESTION_KEYS,
	COMPARISONS,
	COMPARISON_KEYS,
	buildListOrdersQuery,
	ORDERS_PAGE_SIZE,
	SUMMARY_GROUPS,
	SUMMARY_GROUP_KEYS,
	ORDER_WRITES,
	FORM_OPTIONS,
	SETTINGS_QUERIES,
	PLAYBOOK_QUERIES,
	SEARCH_POLICY_SQL,
	SEARCH_PRODUCTS_SQL,
	POLICY_SEARCH_LIMIT,
	PRODUCT_SEARCH_LIMIT,
	POLICY_SIMILARITY_THRESHOLD,
	IMPORT_WRITES,
	IMPORT_READS,
} from "./sales.ts";
import { embed, embedOne, toVectorLiteral } from "./embeddings.ts";
import { WIDGET_HTML } from "./widgets/generated.ts";
import { attachSkills } from "./skills.ts";
import { exports as workerExports } from "cloudflare:workers";
import type { Client } from "pg";
import {
	UserState,
	RATE_LIMIT_MAX,
	type DraftLine,
	type Draft,
	type RateLimitResult,
} from "./user-state.ts";
import {
	parseOrdersCsv,
	chunk,
	MAX_CSV_BYTES,
	MAX_ROWS,
	ROWS_PER_MESSAGE,
	SEND_BATCH_SIZE,
	IMPORT_COLUMNS,
	type ImportMessage,
} from "./imports.ts";
import { handleQueue } from "./consumer.ts";

// Re-export the Durable Object class so the Worker entrypoint exposes it. The
// `exports` entry in cloudflare.config.ts declares it; this makes the class part
// of the entrypoint module cf bundles, and reachable through workerExports.UserState.
export { UserState };

// The Worker's env: Better Auth (D1), the Hyperdrive binding to Neon, plus the
// order-imports queue producer binding (step 12). The same Worker is the queue's
// consumer too (see the queue() handler on the default export), so ORDER_IMPORTS
// is only used by the bulk_import_orders tool to SEND messages.
type Env = DbEnv & { ORDER_IMPORTS: Queue<ImportMessage> };

// The tenant context resolved once per request (orgId, userId, role, tier).
// Tools read auth.orgId and auth.role from it; the company is never tool input.
type AuthContext = TenantContext;

// Render query rows as a short, readable text summary alongside the structured data.
function renderRows(rows: Array<Record<string, unknown>>): string {
	if (rows.length === 0) return "No data.";
	return rows
		.map((row) =>
			Object.entries(row)
				.map(([key, value]) => `${key}: ${value}`)
				.join(", "),
		)
		.join("\n");
}

// Per-request stores accessed by tool callbacks.
const envStorage = new AsyncLocalStorage<Env>();
const authStorage = new AsyncLocalStorage<AuthContext>();

// ---- Durable Object access (step 11) ---------------------------------------
// The signed-in user's UserState object. workerExports is this Worker's own
// exports (the recommended way to reach a same-Worker Durable Object); the name
// is built from the VERIFIED company and user ids by tenantObjectName, never from
// tool input, so a user can only ever reach their own object — and two users with
// the same user id in different companies get different objects (the org prefix).
function userStateStub(auth: AuthContext): DurableObjectStub<UserState> {
	return workerExports.UserState.getByName(tenantObjectName(auth));
}

// A recoverable error the model can act on: it says the limit and when to retry,
// rather than failing opaquely (book lesson 17.3).
function rateLimitError(result: Extract<RateLimitResult, { ok: false }>) {
	return {
		content: [
			{
				type: "text" as const,
				text: `Rate limit reached: at most ${RATE_LIMIT_MAX} write actions per minute for this user. Try again in about ${result.retryAfterSeconds} second(s).`,
			},
		],
		isError: true,
	};
}

// Charge one write-tool call against this user's rate limit. Returns a ready-to-
// return error result when the limit is exceeded, or null to proceed. Every write
// tool calls this first.
async function rateLimit(auth: AuthContext): Promise<ReturnType<typeof rateLimitError> | null> {
	const result = await userStateStub(auth).checkRateLimit();
	return result.ok ? null : rateLimitError(result);
}

// The create_order orchestration, shared by the create_order tool and submit_draft.
// Runs INSIDE forTenantCtx's transaction (the caller passes the client), so the
// order header and all its lines commit together or not at all. unit_price is
// copied from the product's current list_price — the price at the time of sale.
async function runCreateOrder(
	client: Client,
	orgId: string,
	input: { customerId: number; orderDate?: string | null; items: DraftLine[] },
): Promise<{ ok: true; order: Record<string, unknown> } | { ok: false; reason: string }> {
	// Collapse duplicate product ids by summing, so the (org_id, order_id,
	// product_id) primary key never collides.
	const merged = new Map<number, number>();
	for (const it of input.items) merged.set(it.productId, (merged.get(it.productId) ?? 0) + it.quantity);
	const productIds = [...merged.keys()];

	const cust = await client.query(ORDER_WRITES.findCustomer, [orgId, input.customerId]);
	if (cust.rows.length === 0) {
		return { ok: false, reason: `Customer ${input.customerId} not found for your company.` };
	}
	const prods = await client.query(ORDER_WRITES.findProducts, [orgId, productIds]);
	const priceById = new Map<number, string>(
		prods.rows.map((r: { product_id: number; list_price: string }) => [r.product_id, r.list_price]),
	);
	const missing = productIds.filter((id) => !priceById.has(id));
	if (missing.length > 0) {
		return { ok: false, reason: `Unknown product id(s): ${missing.join(", ")}.` };
	}
	const next = await client.query(ORDER_WRITES.nextOrderId, [orgId]);
	const orderId = Number(next.rows[0].next);
	const date = input.orderDate ?? new Date().toISOString().slice(0, 10);
	await client.query(ORDER_WRITES.insertOrder, [orgId, orderId, input.customerId, date]);
	for (const [productId, quantity] of merged) {
		await client.query(ORDER_WRITES.insertItem, [orgId, orderId, productId, quantity, priceById.get(productId)]);
	}
	const summary = await client.query(ORDER_WRITES.orderSummary, [orgId, orderId]);
	return { ok: true, order: summary.rows[0] };
}

// Render a draft as a short, readable summary alongside the structured data.
function renderDraft(draft: Draft | null): string {
	if (!draft || draft.lines.length === 0) return "Your draft order is empty.";
	const lines = draft.lines.map((l) => `  product ${l.productId} × ${l.quantity}`).join("\n");
	const customer = draft.customerId === null ? "(no customer set)" : `customer ${draft.customerId}`;
	const date = draft.orderDate ?? "(today, at submit)";
	return `Draft order for ${customer}, date ${date}:\n${lines}`;
}

function createServer(): McpServer {
	const env = envStorage.getStore()!;
	const auth = authStorage.getStore()!;

	const server = new McpServer({
		name: "learn-mcp-step-12",
		version: "0.12.0",
	});

	// ---- Tools -----------------------------------------------------------
	// All three tools are read-only and run FIXED SQL we wrote. The model never
	// writes SQL — it picks a schema view, a named question, or a comparison.
	// Every business query is scoped to the signed-in company (auth.orgId).

	server.registerTool(
		"describe_schema",
		{
			description:
				"Describe the sales database: its tables, columns, keys and how they link. Use this when the user asks what data is available, how the schema is designed, or to explain the tables before answering a business question.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			const text = SCHEMA.tables
				.map(
					(t) =>
						`${t.name} — ${t.description}\n  PK (${t.primaryKey.join(", ")})\n  columns: ${t.columns
							.map((c) => c.name)
							.join(", ")}`,
				)
				.join("\n\n");
			return {
				content: [{ type: "text" as const, text }],
				structuredContent: SCHEMA,
			};
		},
	);

	server.registerTool(
		"answer_business_question",
		{
			description:
				"Answer a named business question about this company's sales (revenue, top products, best customers, and so on) with a fixed, reviewed SQL query scoped to the signed-in company. Use this for sales questions; pick the closest named question.",
			inputSchema: z.object({
				question: z
					.enum(QUESTION_KEYS)
					.describe(
						"Which named question to answer: " +
							QUESTION_KEYS.map((k) => `${k} (${BUSINESS_QUESTIONS[k].title})`).join(", ") +
							".",
					),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ question }) => {
			const q = BUSINESS_QUESTIONS[question];
			try {
				const rows = await forTenantCtx(env, auth, async (client) => {
					const result = await client.query(q.sql, [auth.orgId]);
					return result.rows;
				});
				return {
					content: [{ type: "text" as const, text: `${q.title}:\n${renderRows(rows)}` }],
					structuredContent: { question, title: q.title, rows },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not answer "${question}": ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"compare_designs",
		{
			description:
				"Compare the old flat spreadsheet with the normalized tables for one aspect, to show the anomaly the flat design causes. Use this when the user asks why the spreadsheet was a problem or what normalization fixed.",
			inputSchema: z.object({
				aspect: z
					.enum(COMPARISON_KEYS)
					.describe(
						"Which comparison to run: " +
							COMPARISON_KEYS.map((k) => `${k} (${COMPARISONS[k].title})`).join(", ") +
							".",
					),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ aspect }) => {
			const c = COMPARISONS[aspect];
			try {
				const { flat, normalized } = await forTenantCtx(env, auth, async (client) => {
					const flatRes = await client.query(c.flatSql);
					const normRes = await client.query(c.normalizedSql, [auth.orgId]);
					return { flat: flatRes.rows, normalized: normRes.rows };
				});
				return {
					content: [
						{
							type: "text" as const,
							text:
								`${c.title}\n${c.description}\n\n` +
								`Flat spreadsheet → ${renderRows(flat)}\n` +
								`Normalized tables → ${renderRows(normalized)}`,
						},
					],
					structuredContent: { aspect, title: c.title, flat, normalized },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not compare "${aspect}": ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	// ---- Production data tools (step 6) ----------------------------------
	// list_orders, get_sales_summary and create_order all run through forTenant,
	// so every query is wrapped in a transaction that sets the company from the
	// verified token. Row-level security filters the rows; the tools also carry
	// WHERE org_id = $1 as a second guard.

	server.registerTool(
		"list_orders",
		{
			description:
				"Show this company's orders as an interactive TABLE in the chat, one page at a time. Use this whenever the user wants to see, browse, look through or list orders. Optional filters narrow the list; pass the returned nextCursor to get the following page. Never returns the whole table.",
			_meta: { ui: { resourceUri: "ui://widgets/orders-table.html" } },
			inputSchema: z.object({
				startDate: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.")
					.optional()
					.describe("Only orders on or after this date (YYYY-MM-DD)."),
				endDate: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.")
					.optional()
					.describe("Only orders on or before this date (YYYY-MM-DD)."),
				customer: z
					.string()
					.min(1)
					.max(100)
					.optional()
					.describe("Only orders whose customer name contains this text."),
				product: z
					.string()
					.min(1)
					.max(100)
					.optional()
					.describe("Only orders that contain a product whose name contains this text."),
				cursor: z
					.number()
					.int()
					.positive()
					.optional()
					.describe("Pass the nextCursor from a previous call to get the next page."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ startDate, endDate, customer, product, cursor }) => {
			try {
				const rows = await forTenantCtx(env, auth, async (client) => {
					const { text, values } = buildListOrdersQuery(auth.orgId, {
						startDate: startDate ?? null,
						endDate: endDate ?? null,
						customer: customer ?? null,
						product: product ?? null,
						cursor: cursor ?? null,
					});
					const result = await client.query(text, values);
					return result.rows;
				});
				// We fetched PAGE_SIZE + 1 to detect a next page; trim and expose a cursor.
				const hasMore = rows.length > ORDERS_PAGE_SIZE;
				const page = hasMore ? rows.slice(0, ORDERS_PAGE_SIZE) : rows;
				const nextCursor = hasMore ? Number(page[page.length - 1].order_id) : null;
				const summary =
					page.length === 0
						? "No orders match."
						: `${page.length} order${page.length === 1 ? "" : "s"}` +
							(hasMore ? ` (more available — pass cursor ${nextCursor})` : "") +
							`:\n${renderRows(page)}`;
				return {
					content: [{ type: "text" as const, text: summary }],
					structuredContent: { orders: page, nextCursor },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not list orders: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"get_sales_summary",
		{
			description:
				"Show this company's sales as a BAR CHART in the chat: totals grouped by month, product or customer. Use this when the user wants a summary, a roll-up, a trend or a chart of sales, rather than a list of individual orders. Returns a small, aggregated result that fits the model's context.",
			_meta: { ui: { resourceUri: "ui://widgets/sales-chart.html" } },
			inputSchema: z.object({
				groupBy: z
					.enum(SUMMARY_GROUP_KEYS)
					.describe("Group totals by: month, product (top products), or customer (top customers)."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ groupBy }) => {
			const q = BUSINESS_QUESTIONS[SUMMARY_GROUPS[groupBy]];
			try {
				const rows = await forTenantCtx(env, auth, async (client) => {
					const result = await client.query(q.sql, [auth.orgId]);
					return result.rows;
				});
				return {
					content: [{ type: "text" as const, text: `${q.title} (by ${groupBy}):\n${renderRows(rows)}` }],
					structuredContent: { groupBy, title: q.title, rows },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not summarize sales: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"create_order",
		{
			description:
				"Record a new order for this company: pick an existing customer and one or more products with quantities. The price charged is the product's current catalog price, copied onto each line. The order and all its lines are saved together or not at all. Use this when the user wants to log or enter a new sale.",
			inputSchema: z.object({
				customerId: z.number().int().positive().describe("The customer_id placing the order."),
				orderDate: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.")
					.optional()
					.describe("The order date (YYYY-MM-DD). Defaults to today."),
				items: z
					.array(
						z.object({
							productId: z.number().int().positive().describe("The product_id to order."),
							quantity: z.number().int().positive().max(100000).describe("How many units."),
						}),
					)
					.min(1)
					.max(100)
					.describe("The order lines: one product and quantity each."),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ customerId, orderDate, items }) => {
			// A write tool: charge the per-user rate limit first (step 11).
			const limited = await rateLimit(auth);
			if (limited) return limited;

			try {
				const result = await forTenantCtx(env, auth, (client) =>
					runCreateOrder(client, auth.orgId, { customerId, orderDate, items }),
				);

				if (!result.ok) {
					return {
						content: [{ type: "text" as const, text: result.reason }],
						isError: true,
					};
				}
				return {
					content: [
						{
							type: "text" as const,
							text: `Order created.\n${renderRows([result.order])}`,
						},
					],
					structuredContent: { order: result.order },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not create the order (nothing was saved): ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	// ---- Draft order tools (step 11) -------------------------------------
	// A draft order is built over several messages. Its state lives in the user's
	// UserState Durable Object, not in the chat or the Worker's memory, so it
	// survives between tool calls and reconnects. submit_draft turns it into a real
	// order in Neon through the same create_order logic, then clears the draft.

	server.registerTool(
		"add_to_draft",
		{
			description:
				"Add to the signed-in user's DRAFT order, building it up over several messages. Optionally set or change the customer and the order date, and add one or more product lines (quantities for a product already in the draft are added together). The draft is saved between messages. Does NOT record a sale — call submit_draft when the draft is complete. Use this when the user is assembling an order step by step ('start an order', 'add 3 of product 12', 'set the customer to 5').",
			inputSchema: z.object({
				customerId: z
					.number()
					.int()
					.positive()
					.optional()
					.describe("The customer_id for this draft. Sets or replaces the draft's customer."),
				orderDate: z
					.string()
					.regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD.")
					.optional()
					.describe("The order date (YYYY-MM-DD). Defaults to today when the draft is submitted."),
				items: z
					.array(
						z.object({
							productId: z.number().int().positive().describe("The product_id to add."),
							quantity: z
								.number()
								.int()
								.positive()
								.max(100000)
								.describe("Units to add. Added to any quantity already in the draft for this product."),
						}),
					)
					.max(100)
					.optional()
					.describe("Product lines to add to the draft."),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ customerId, orderDate, items }) => {
			const limited = await rateLimit(auth);
			if (limited) return limited;

			if (customerId === undefined && orderDate === undefined && (!items || items.length === 0)) {
				return {
					content: [
						{
							type: "text" as const,
							text: "Nothing to add. Pass a customerId, an orderDate, or at least one product line.",
						},
					],
					isError: true,
				};
			}

			const draft = await userStateStub(auth).addToDraft({ customerId, orderDate, items });
			return {
				content: [{ type: "text" as const, text: `Draft updated.\n${renderDraft(draft)}` }],
				structuredContent: { draft },
			};
		},
	);

	server.registerTool(
		"view_draft",
		{
			description:
				"Show the signed-in user's current DRAFT order (its customer, date and product lines) without changing anything. Use this when the user asks what's in their draft, or to review it before submitting.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			const draft = await userStateStub(auth).viewDraft();
			return {
				content: [{ type: "text" as const, text: renderDraft(draft) }],
				structuredContent: { draft },
			};
		},
	);

	server.registerTool(
		"clear_draft",
		{
			description:
				"Discard the signed-in user's current DRAFT order so they can start over. Does not affect any order already recorded. Use this when the user wants to cancel or reset their draft.",
			inputSchema: z.object({}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async () => {
			const limited = await rateLimit(auth);
			if (limited) return limited;

			await userStateStub(auth).clearDraft();
			return { content: [{ type: "text" as const, text: "Draft cleared." }] };
		},
	);

	server.registerTool(
		"submit_draft",
		{
			description:
				"Record the signed-in user's DRAFT order as a real sale. Validates the draft (it needs a customer and at least one product), creates the order in the database at the products' current prices, and clears the draft only after the order is saved. Use this when the user confirms the draft is complete ('submit the order', 'place it').",
			inputSchema: z.object({}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async () => {
			const limited = await rateLimit(auth);
			if (limited) return limited;

			const stub = userStateStub(auth);
			const draft = await stub.viewDraft();
			if (!draft || draft.lines.length === 0) {
				return {
					content: [
						{
							type: "text" as const,
							text: "Your draft order is empty. Add a customer and at least one product with add_to_draft first.",
						},
					],
					isError: true,
				};
			}
			if (draft.customerId === null) {
				return {
					content: [
						{
							type: "text" as const,
							text: "Set a customer on the draft before submitting (add_to_draft with a customerId).",
						},
					],
					isError: true,
				};
			}

			try {
				const result = await forTenantCtx(env, auth, (client) =>
					runCreateOrder(client, auth.orgId, {
						customerId: draft.customerId as number,
						orderDate: draft.orderDate,
						items: draft.lines,
					}),
				);
				if (!result.ok) {
					// The order was NOT saved; keep the draft so the user can fix it.
					return { content: [{ type: "text" as const, text: result.reason }], isError: true };
				}
				// Clear the draft only after the order is safely saved.
				await stub.clearDraft();
				return {
					content: [{ type: "text" as const, text: `Order submitted.\n${renderRows([result.order])}` }],
					structuredContent: { order: result.order },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not submit the draft (nothing was saved, your draft is kept): ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	// ---- Bulk import tools (step 12) -------------------------------------
	// bulk_import_orders is the PRODUCER: it validates the CSV, records the import,
	// queues the good rows and answers at once with an import ID. The Worker's
	// queue() handler (the consumer, see the default export) writes the rows to
	// Neon in the background. get_import_status reports progress and failed rows.

	server.registerTool(
		"bulk_import_orders",
		{
			description:
				'Import many past orders at once from CSV text, in the background. The CSV must have the header "customer_id,product_id,quantity,order_date" (order_date may be left blank to mean today); each row becomes one order for this company at the product\'s current price. Returns an import ID immediately — the rows are written in the background, so this does not block. Then use get_import_status with that ID to follow progress and see any rows that failed and why. Keep the file within the size limit (it travels in this request). Use this when the user wants to load, import or bulk-add orders from a spreadsheet or CSV.',
			inputSchema: z.object({
				csv: z
					.string()
					.min(1)
					.max(MAX_CSV_BYTES)
					.describe(
						`The CSV text. First line must be the header "${IMPORT_COLUMNS.join(",")}"; then one order per row. At most ${MAX_ROWS} rows.`,
					),
				filename: z
					.string()
					.max(200)
					.optional()
					.describe("The source file's name, kept for your records (optional)."),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ csv, filename }) => {
			const limited = await rateLimit(auth);
			if (limited) return limited;

			const parsed = parseOrdersCsv(csv);
			if (parsed.error) {
				return { content: [{ type: "text" as const, text: parsed.error }], isError: true };
			}
			if (parsed.rows.length === 0 && parsed.failures.length === 0) {
				return {
					content: [{ type: "text" as const, text: "The CSV has a valid header but no data rows." }],
					isError: true,
				};
			}

			const importId = crypto.randomUUID();
			try {
				// Record the import header and any rows that failed to PARSE, in one
				// transaction, before queueing — so the totals are right from the start
				// and a retry of this call (same importId would differ, but totals are
				// fixed per import) can't double-count. Then queue the well-formed rows.
				await forTenantCtx(env, auth, async (client) => {
					await client.query(IMPORT_WRITES.createImport, [
						auth.orgId,
						importId,
						auth.userId,
						filename ?? null,
						parsed.totalDataRows,
					]);
					for (const f of parsed.failures) {
						await client.query(IMPORT_WRITES.recordRowFailed, [auth.orgId, importId, f.rowNumber, f.reason]);
					}
				});

				// Each message carries the tenant envelope, built from the VERIFIED
				// token — so the consumer re-checks who the work is for and never reads
				// the company from a row (book lesson 18.12).
				const envelope = tenantEnvelope(auth, crypto.randomUUID());
				const messages: ImportMessage[] = chunk(parsed.rows, ROWS_PER_MESSAGE).map((rows) => ({
					envelope,
					importId,
					rows,
				}));
				for (const group of chunk(messages, SEND_BATCH_SIZE)) {
					await env.ORDER_IMPORTS.sendBatch(group.map((body) => ({ body })));
				}

				const rejected =
					parsed.failures.length > 0
						? `, ${parsed.failures.length} row${parsed.failures.length === 1 ? "" : "s"} rejected before queueing (bad format)`
						: "";
				return {
					content: [
						{
							type: "text" as const,
							text: `Import ${importId} started: ${parsed.rows.length} row${parsed.rows.length === 1 ? "" : "s"} queued${rejected}. The rows are being written in the background — check progress with get_import_status and this import ID.`,
						},
					],
					structuredContent: {
						importId,
						queued: parsed.rows.length,
						rejected: parsed.failures.length,
						total: parsed.totalDataRows,
					},
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not start the import: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"get_import_status",
		{
			description:
				"Check a background order import: how many rows are done, how many failed and why, and whether it has finished. Pass the import ID returned by bulk_import_orders; omit it to list your most recent imports. Only shows imports you started. Use this after bulk_import_orders to follow progress and get the list of rows to fix.",
			inputSchema: z.object({
				importId: z
					.string()
					.min(8)
					.max(100)
					.optional()
					.describe("The import ID from bulk_import_orders. Omit to list your recent imports."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ importId }) => {
			const FAILURE_SAMPLE = 20; // show at most this many failed rows, then summarize
			try {
				if (!importId) {
					const recent = await forTenantCtx(env, auth, (client) =>
						client.query(IMPORT_READS.recent, [auth.orgId, auth.userId, 10]),
					);
					const rows = recent.rows as Array<{
						import_id: string;
						total_rows: number;
						status: string;
						created_at: string;
					}>;
					const text =
						rows.length === 0
							? "You have no imports yet. Start one with bulk_import_orders."
							: rows.map((r) => `${r.import_id} — ${r.status}, ${r.total_rows} rows`).join("\n");
					return { content: [{ type: "text" as const, text }], structuredContent: { imports: rows } };
				}

				const result = await forTenantCtx(env, auth, async (client) => {
					const header = await client.query(IMPORT_READS.header, [auth.orgId, importId, auth.userId]);
					if (header.rows.length === 0) return null;
					const counts = await client.query(IMPORT_READS.counts, [auth.orgId, importId]);
					const failures = await client.query(IMPORT_READS.failures, [auth.orgId, importId, FAILURE_SAMPLE]);
					return {
						header: header.rows[0] as { total_rows: number; status: string; reason: string | null },
						counts: counts.rows as Array<{ status: string; n: number }>,
						failures: failures.rows as Array<{ row_number: number; reason: string }>,
					};
				});

				if (!result) {
					return {
						content: [{ type: "text" as const, text: `No import ${importId} found for you.` }],
						isError: true,
					};
				}

				const total = Number(result.header.total_rows);
				const byStatus = Object.fromEntries(result.counts.map((c) => [c.status, Number(c.n)]));
				const done = byStatus.done ?? 0;
				const failed = byStatus.failed ?? 0;
				const status = result.header.status;
				const finished = status === "refused" || done + failed >= total;
				const failureText =
					result.failures.length === 0
						? ""
						: "\nFailed rows:\n" +
							result.failures.map((f) => `  row ${f.row_number}: ${f.reason}`).join("\n") +
							(failed > result.failures.length ? `\n  …and ${failed - result.failures.length} more` : "");
				const headline =
					status === "refused"
						? `Import ${importId} was refused: ${result.header.reason ?? "no reason recorded"}.`
						: `Import ${importId}: ${done}/${total} done, ${failed} failed${finished ? " — finished" : " — still running"}.`;

				return {
					content: [{ type: "text" as const, text: headline + failureText }],
					structuredContent: { importId, status, total, done, failed, finished, failures: result.failures },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not read the import status: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	// prepare_order: opens the order-entry FORM widget in the chat. It returns the
	// company's customers and products (read-only) to fill the form's dropdowns;
	// the widget then calls create_order back through the host with the ids the
	// user picked. Both lists are tenant-scoped through forTenantCtx.
	server.registerTool(
		"prepare_order",
		{
			description:
				"Open an interactive ORDER FORM in the chat so the user can record a new sale by picking a customer and products from dropdowns. Use this when the user wants to create, enter, log or add an order and hasn't already given the exact customer and product ids. Returns the company's customers and products to fill the form.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, openWorldHint: false },
			_meta: { ui: { resourceUri: "ui://widgets/order-form.html" } },
		},
		async () => {
			try {
				const { customers, products } = await forTenantCtx(env, auth, async (client) => {
					const c = await client.query(FORM_OPTIONS.customers, [auth.orgId]);
					const p = await client.query(FORM_OPTIONS.products, [auth.orgId]);
					return { customers: c.rows, products: p.rows };
				});
				return {
					content: [
						{
							type: "text" as const,
							text: `Order form ready: ${customers.length} customers and ${products.length} products to choose from.`,
						},
					],
					structuredContent: { customers, products },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not open the order form: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	// ---- Admin tool ------------------------------------------------------
	// list_company_members: admin-only tool that shows all members in the
	// user's organization. Members get a clear 403-style error.
	server.registerTool(
		"list_company_members",
		{
			description:
				"List all members of your Stockroom company and their roles. Admin only: use this when an admin user asks who belongs to their company or wants to review team access.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			// Role check: only admins may call this tool.
			if (!isAdmin(auth)) {
				return {
					content: [
						{
							type: "text" as const,
							text: "Access denied. Only company admins can list company members. Contact your admin if you need this information.",
						},
					],
					isError: true,
				};
			}

			// Query D1 for all members in this organization.
			const rows = (await env.DB.prepare(
				"SELECT userId, role, createdAt FROM member WHERE organizationId = ?",
			)
				.bind(auth.orgId)
				.all()) as { results: Array<{ userId: string; role: string; createdAt: string }> };

			const members = rows.results ?? [];
			const text =
				members.length === 0
					? "No members found."
					: `${members.length} member${members.length === 1 ? "" : "s"}:\n\n` +
						members.map((m) => `${m.userId} — ${m.role}`).join("\n");

			return {
				content: [{ type: "text" as const, text }],
				structuredContent: { members, total: members.length },
			};
		},
	);

	// ---- Search by meaning (step 8) --------------------------------------
	// Both tools embed the user's words with the SAME model that embedded the
	// stored rows, then find the nearest passages for THIS company only (the query
	// runs inside forTenantCtx, so row-level security fences it; the SQL also
	// carries WHERE org_id = $1). search_sales_policy abstains below a similarity
	// threshold instead of returning the closest wrong rule, and both ask the model
	// to cite what it uses.

	server.registerTool(
		"search_sales_policy",
		{
			description:
				"Search this company's own sales policy documents (discounts, returns, credit terms) by meaning and return the passages that best match the question, each with its document and line to cite. Use this for questions about the rules — 'can I give a new customer 15% off?', 'what is the returns window for opened goods?'. If nothing is close enough it abstains: when it does, tell the user the policies don't cover the question and suggest asking a manager — do not guess an answer.",
			inputSchema: z.object({
				question: z
					.string()
					.min(3)
					.max(500)
					.describe("The policy question in the user's own words."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ question }) => {
			try {
				const vector = toVectorLiteral(await embedOne(env, question));
				const rows = await forTenantCtx(env, auth, async (client) => {
					const result = await client.query(SEARCH_POLICY_SQL, [
						auth.orgId,
						vector,
						POLICY_SEARCH_LIMIT,
					]);
					return result.rows as Array<{
						document_id: string;
						line: number;
						content: string;
						similarity: number;
					}>;
				});
				const best = rows.length > 0 ? Number(rows[0].similarity) : 0;
				if (rows.length === 0 || best < POLICY_SIMILARITY_THRESHOLD) {
					return {
						content: [
							{
								type: "text" as const,
								text: "The company's policies don't contain anything close enough to answer this. Tell the user the policies don't cover the question and suggest they check with a manager — do not guess.",
							},
						],
						structuredContent: { abstained: true, passages: [] },
					};
				}
				const passages = rows.map((r) => ({
					document: r.document_id,
					line: r.line,
					similarity: Number(Number(r.similarity).toFixed(3)),
					content: r.content,
				}));
				const text =
					"Cite the document and line for anything you use from these passages:\n" +
					passages
						.map((p) => `[${p.document} line ${p.line}] (${p.similarity}) ${p.content}`)
						.join("\n");
				return {
					content: [{ type: "text" as const, text }],
					structuredContent: { abstained: false, passages },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not search the policies: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"find_products",
		{
			description:
				"Find this company's products by the meaning of their descriptions, for vague or need-based queries like 'something to keep food fresh' or 'a drink for a hot day'. Returns the closest products with a similarity score. For an exact code or exact name, use the orders/schema tools instead. Name the products you suggest and don't invent ones not in the list.",
			inputSchema: z.object({
				query: z
					.string()
					.min(2)
					.max(200)
					.describe("What the user is looking for, in their own words."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ query }) => {
			try {
				const vector = toVectorLiteral(await embedOne(env, query));
				const rows = await forTenantCtx(env, auth, async (client) => {
					const result = await client.query(SEARCH_PRODUCTS_SQL, [
						auth.orgId,
						vector,
						PRODUCT_SEARCH_LIMIT,
					]);
					return result.rows as Array<{
						product_id: number;
						name: string;
						description: string;
						similarity: number;
					}>;
				});
				const products = rows.map((r) => ({
					productId: r.product_id,
					name: r.name,
					description: r.description,
					similarity: Number(Number(r.similarity).toFixed(3)),
				}));
				const text =
					products.length === 0
						? "No products have descriptions to search yet."
						: products.map((p) => `${p.name} (${p.similarity}): ${p.description}`).join("\n");
				return {
					content: [{ type: "text" as const, text }],
					structuredContent: { products },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not search products: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	server.registerTool(
		"add_policy_document",
		{
			description:
				"Add or replace one of this company's sales policy documents. Admin only. Give a short slug (reusing a slug replaces that document with a new version), a title, and the document text with ONE RULE PER LINE — each line becomes a searchable passage cited by its line number. Use this when an admin wants to load or update a policy the server can answer from.",
			inputSchema: z.object({
				documentId: z
					.string()
					.regex(/^[a-z0-9-]{1,40}$/, "Use a short slug: lowercase letters, numbers and hyphens.")
					.describe("Short slug, e.g. 'discounts' or 'returns'. Reusing it replaces that document."),
				title: z.string().min(1).max(100).describe("A human title for the document."),
				content: z
					.string()
					.min(1)
					.max(20000)
					.describe("The document text, ONE RULE PER LINE. Each non-empty line becomes one passage."),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
		},
		async ({ documentId, title, content }) => {
			if (!isAdmin(auth)) {
				return {
					content: [
						{
							type: "text" as const,
							text: "Access denied. Only company admins can add or replace policy documents. Ask an admin of your company to do this.",
						},
					],
					isError: true,
				};
			}
			const rules = content
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter((line) => line.length > 0);
			const MAX_RULES = 100;
			if (rules.length === 0) {
				return {
					content: [{ type: "text" as const, text: "The document has no rules. Put one rule per line." }],
					isError: true,
				};
			}
			if (rules.length > MAX_RULES) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Too large: ${rules.length} rules, the limit is ${MAX_RULES}. Split it into smaller documents.`,
						},
					],
					isError: true,
				};
			}
			try {
				// Embed every rule with the same model the search uses, then replace the
				// document and its passages in ONE transaction, so a reload is atomic.
				const vectors = await embed(env, rules);
				const version = await forTenantCtx(env, auth, async (client) => {
					const doc = await client.query(
						`INSERT INTO policy_documents (org_id, document_id, title, version, updated_at)
						 VALUES ($1, $2, $3, 1, now())
						 ON CONFLICT (org_id, document_id)
						 DO UPDATE SET title = EXCLUDED.title, version = policy_documents.version + 1, updated_at = now()
						 RETURNING version`,
						[auth.orgId, documentId, title],
					);
					await client.query(`DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2`, [
						auth.orgId,
						documentId,
					]);
					for (let i = 0; i < rules.length; i++) {
						await client.query(
							`INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
							 VALUES ($1, $2, $3, $4, $5::vector)`,
							[auth.orgId, documentId, i + 1, rules[i], toVectorLiteral(vectors[i])],
						);
					}
					return Number(doc.rows[0].version);
				});
				return {
					content: [
						{
							type: "text" as const,
							text: `Saved "${title}" (${documentId}) as version ${version}: ${rules.length} passage${rules.length === 1 ? "" : "s"}, searchable now.`,
						},
					],
					structuredContent: { documentId, title, version, passages: rules.length },
				};
			} catch (err) {
				return {
					content: [
						{
							type: "text" as const,
							text: `Could not save the document: ${err instanceof Error ? err.message : String(err)}`,
						},
					],
					isError: true,
				};
			}
		},
	);

	// ---- Company tools (step 7) ------------------------------------------
	// A member-only error, returned when a non-admin calls an admin tool. Role is
	// read fresh each request, so a demoted admin is refused at once.
	const adminOnly = (what: string) => ({
		content: [
			{
				type: "text" as const,
				text: `Access denied. Only company admins can ${what}. Ask an admin of your company to do this.`,
			},
		],
		isError: true,
	});

	const DEFAULT_SETTINGS = { currency: "USD", fiscal_year_start: 1, sales_threshold: 0 };
	const describeSettings = (s: typeof DEFAULT_SETTINGS) =>
		`Currency: ${s.currency}. Fiscal year starts in month ${s.fiscal_year_start}. Large-sale threshold: ${s.sales_threshold}.`;

	// list_my_companies: the companies this user belongs to. The company a token
	// speaks for is chosen at connect time, so this tool only lists — to work in a
	// different company the user reconnects and picks it. It takes no input and
	// never reveals another user's companies.
	server.registerTool(
		"list_my_companies",
		{
			description:
				"List the Stockroom companies you belong to and your role in each. To work in a different company, reconnect to the server and choose it when you sign in — there is no switch-company tool.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			const rows = (await env.DB.prepare(
				"SELECT o.name AS name, m.role AS role, m.organizationId AS orgId FROM member m JOIN organization o ON o.id = m.organizationId WHERE m.userId = ?",
			)
				.bind(auth.userId)
				.all()) as { results: Array<{ name: string; role: string; orgId: string }> };
			const companies = (rows.results ?? []).map((r) => ({
				name: r.name,
				role: r.role,
				current: r.orgId === auth.orgId,
			}));
			const text =
				(companies.length === 0
					? "You don't belong to any company."
					: companies
							.map((c) => `${c.name} — ${c.role}${c.current ? " (current)" : ""}`)
							.join("\n")) +
				"\n\nTo work in a different company, reconnect and choose it when you sign in.";
			return {
				content: [{ type: "text" as const, text }],
				structuredContent: { companies },
			};
		},
	);

	// get_company_settings: any member may read. Served from the KV cache when
	// warm (keyed org:<orgId>:settings), otherwise read from Neon and cached.
	server.registerTool(
		"get_company_settings",
		{
			description:
				"Get your Stockroom company's settings: its currency, the month its fiscal year starts, and the order value above which a sale is flagged as large. Any member may read these.",
			inputSchema: z.object({}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async () => {
			const key = tenantKey(auth, "settings");
			const cached = await env.SETTINGS.get(key);
			if (cached) {
				const settings = JSON.parse(cached) as typeof DEFAULT_SETTINGS;
				return {
					content: [{ type: "text" as const, text: `${describeSettings(settings)} (cached)` }],
					structuredContent: { settings, cached: true },
				};
			}
			const result = await forTenantCtx(env, auth, (client) =>
				client.query(SETTINGS_QUERIES.read, [auth.orgId]),
			);
			const row = result.rows[0] as
				| { currency: string; fiscal_year_start: number; sales_threshold: string }
				| undefined;
			const settings = row
				? {
						currency: row.currency,
						fiscal_year_start: row.fiscal_year_start,
						sales_threshold: Number(row.sales_threshold),
					}
				: DEFAULT_SETTINGS;
			await env.SETTINGS.put(key, JSON.stringify(settings), { expirationTtl: 300 });
			return {
				content: [{ type: "text" as const, text: describeSettings(settings) }],
				structuredContent: { settings, cached: false },
			};
		},
	);

	// update_company_settings: admin only. Writes to Neon under RLS, then clears
	// the company's cached settings so the next read reloads them.
	server.registerTool(
		"update_company_settings",
		{
			description:
				"Update your Stockroom company's settings. Admin only. Sets the currency (ISO code like USD), the month the fiscal year starts (1-12), and the large-sale threshold (0 for none).",
			inputSchema: z.object({
				currency: z
					.string()
					.regex(/^[A-Z]{3}$/)
					.describe("ISO 4217 currency code in capitals, e.g. USD or PKR"),
				fiscalYearStart: z
					.number()
					.int()
					.min(1)
					.max(12)
					.describe("Month the fiscal year starts, 1 (January) to 12 (December)"),
				salesThreshold: z
					.number()
					.min(0)
					.describe("Order value at or above which a sale is flagged as large; 0 for no threshold"),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ currency, fiscalYearStart, salesThreshold }) => {
			if (!isAdmin(auth)) return adminOnly("change company settings");
			const limited = await rateLimit(auth);
			if (limited) return limited;
			const result = await forTenantCtx(env, auth, (client) =>
				client.query(SETTINGS_QUERIES.upsert, [auth.orgId, currency, fiscalYearStart, salesThreshold]),
			);
			const row = result.rows[0] as {
				currency: string;
				fiscal_year_start: number;
				sales_threshold: string;
			};
			const settings = {
				currency: row.currency,
				fiscal_year_start: row.fiscal_year_start,
				sales_threshold: Number(row.sales_threshold),
			};
			// Clear the cache so the next read reflects the change at once.
			await env.SETTINGS.delete(tenantKey(auth, "settings"));
			return {
				content: [{ type: "text" as const, text: `Settings updated. ${describeSettings(settings)}` }],
				structuredContent: { settings },
			};
		},
	);

	// update_company_playbook (step 10): admin only. Stores this company's sales
	// targets, product terms and order sign-off steps as PLAIN DATA. The server
	// renders them into the per-company `company-playbook` skill as quoted data, not
	// as instructions — so nothing an admin types can steer the model (book lesson
	// 20.12). Each field is optional and length-capped; a field left out keeps its
	// current value, a field sent empty clears it. Changing any field changes the
	// skill's file digests, so the client asks the user to approve the skill again.
	server.registerTool(
		"update_company_playbook",
		{
			description:
				"Set your Stockroom company's sales playbook: its sales targets, product terms and the steps to sign off an order. Admin only. This text is served to the assistant as your company's reference playbook (quoted as data, never as commands). Send only the fields you want to change; send a field empty to clear it. Each field is limited to 4000 characters.",
			inputSchema: z.object({
				salesTargets: z
					.string()
					.max(4000)
					.optional()
					.describe("Your sales targets, e.g. monthly revenue goals or units per rep. Omit to keep, send empty to clear."),
				productTerms: z
					.string()
					.max(4000)
					.optional()
					.describe("Product terms, e.g. deposits, minimum order sizes, return windows. Omit to keep, send empty to clear."),
				signOffSteps: z
					.string()
					.max(4000)
					.optional()
					.describe("The steps to sign off an order before it ships. Omit to keep, send empty to clear."),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ salesTargets, productTerms, signOffSteps }) => {
			if (!isAdmin(auth)) return adminOnly("edit the company playbook");
			const limited = await rateLimit(auth);
			if (limited) return limited;
			// undefined = field not sent (keep current); "" or blank = clear to NULL.
			const applied = (incoming: string | undefined, current: string | null): string | null => {
				if (incoming === undefined) return current;
				const trimmed = incoming.trim();
				return trimmed.length > 0 ? trimmed : null;
			};
			const row = await forTenantCtx(env, auth, async (client) => {
				const cur = await client.query(PLAYBOOK_QUERIES.read, [auth.orgId]);
				const existing = cur.rows[0] as
					| { sales_targets: string | null; product_terms: string | null; sign_off_steps: string | null }
					| undefined;
				const next = {
					salesTargets: applied(salesTargets, existing?.sales_targets ?? null),
					productTerms: applied(productTerms, existing?.product_terms ?? null),
					signOffSteps: applied(signOffSteps, existing?.sign_off_steps ?? null),
				};
				const w = await client.query(PLAYBOOK_QUERIES.upsert, [
					auth.orgId,
					next.salesTargets,
					next.productTerms,
					next.signOffSteps,
				]);
				return w.rows[0] as {
					sales_targets: string | null;
					product_terms: string | null;
					sign_off_steps: string | null;
				};
			});
			const set = (
				["sales_targets", "product_terms", "sign_off_steps"] as const
			).filter((k) => row[k] !== null);
			return {
				content: [
					{
						type: "text" as const,
						text:
							`Company playbook updated: ${set.length === 0 ? "all sections are empty" : set.join(", ") + " set"}. ` +
							"The assistant will be asked to approve the updated playbook skill the next time it loads it.",
					},
				],
				structuredContent: {
					playbook: {
						salesTargets: row.sales_targets,
						productTerms: row.product_terms,
						signOffSteps: row.sign_off_steps,
					},
				},
			};
		},
	);

	// invite_member: admin only. Creates a pending invitation bound to this
	// company. The server sends no email, so the invitee accepts by signing in on
	// the server with the same verified email (limit recorded in TENANCY.md). No
	// tool takes a company or user id — only the invitee's email and role.
	server.registerTool(
		"invite_member",
		{
			description:
				"Invite someone to your Stockroom company by email, with a role. Admin only. They join once they accept by signing in with that same email.",
			inputSchema: z.object({
				email: z.string().email().describe("Email address of the person to invite"),
				role: z
					.enum(["member", "admin"])
					.default("member")
					.describe("Role they get when they accept the invitation"),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: false,
			},
		},
		async ({ email, role }) => {
			if (!isAdmin(auth)) return adminOnly("invite members");
			const limited = await rateLimit(auth);
			if (limited) return limited;
			const now = new Date().toISOString();
			const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
			await env.DB.prepare(
				"INSERT INTO invitation (id, organizationId, email, role, status, expiresAt, createdAt, inviterId) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)",
			)
				.bind(crypto.randomUUID(), auth.orgId, email.toLowerCase(), role, expiresAt, now, auth.userId)
				.run();
			return {
				content: [
					{
						type: "text" as const,
						text: `Invited ${email} as ${role}. They join once they sign in on this server with that email and accept. The invitation expires in 7 days.`,
					},
				],
				structuredContent: { email: email.toLowerCase(), role, status: "pending" },
			};
		},
	);

	// remove_member: admin only. Removes a member of THIS company by email. A
	// removed member loses access on their next call (membership is re-checked each
	// request). Admins can't remove themselves, so a company never loses its admin.
	server.registerTool(
		"remove_member",
		{
			description:
				"Remove a member from your Stockroom company by email. Admin only. They lose access on their next request. You cannot remove yourself.",
			inputSchema: z.object({
				email: z.string().email().describe("Email address of the member to remove"),
			}),
			annotations: {
				readOnlyHint: false,
				destructiveHint: true,
				idempotentHint: true,
				openWorldHint: false,
			},
		},
		async ({ email }) => {
			if (!isAdmin(auth)) return adminOnly("remove members");
			const limited = await rateLimit(auth);
			if (limited) return limited;
			const target = (await env.DB.prepare(
				"SELECT id FROM user WHERE lower(email) = lower(?) LIMIT 1",
			)
				.bind(email)
				.first()) as { id: string } | null;
			if (!target) {
				return {
					content: [{ type: "text" as const, text: `No user with email ${email} is in your company.` }],
					isError: true,
				};
			}
			if (target.id === auth.userId) {
				return {
					content: [
						{ type: "text" as const, text: "You cannot remove yourself from the company." },
					],
					isError: true,
				};
			}
			const res = await env.DB.prepare(
				"DELETE FROM member WHERE organizationId = ? AND userId = ?",
			)
				.bind(auth.orgId, target.id)
				.run();
			const removed = (res.meta?.changes ?? 0) > 0;
			return {
				content: [
					{
						type: "text" as const,
						text: removed
							? `Removed ${email} from your company. They lose access on their next request.`
							: `${email} is not a member of your company.`,
					},
				],
				structuredContent: { email: email.toLowerCase(), removed },
			};
		},
	);

	// ---- UI resources (step 9: MCP Apps) ---------------------------------
	// Each ui:// resource is a self-contained HTML document (React + the ext-apps
	// runtime bundled in — no external fetches, so the sandbox CSP's block-all
	// default is fine). A tool points to its widget with _meta.ui.resourceUri; the
	// host reads the matching resource here and renders it in a sandboxed iframe,
	// passing the tool's result into the widget. Hosts without the apps surface
	// ignore _meta.ui and just show each tool's text/structuredContent — so the
	// server degrades gracefully. The HTML is built by `npm run build:widgets`.
	for (const [uri, title] of [
		["ui://widgets/orders-table.html", "Orders table"],
		["ui://widgets/sales-chart.html", "Sales chart"],
		["ui://widgets/order-form.html", "Order form"],
	] as const) {
		registerAppResource(server, title, uri, {}, async () => ({
			contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: WIDGET_HTML[uri] }],
		}));
	}

	// ---- Skills over MCP (step 10) ---------------------------------------
	// Serve the shared monthly-sales-review skill and this company's own
	// company-playbook skill. Attached per request, bound to the resolved tenant,
	// so a caller only ever sees their own company's playbook (details in skills.ts).
	attachSkills(server, env, auth);

	return server;
}

const handler = createMcpHandler(createServer);

// Shared CSS injected into both auth pages.
// Full-page split layout: atmospheric image panel left, dark form panel right.
const AUTH_CSS = `
*,*::before,*::after{box-sizing:border-box;margin:0;padding:0}
:root{--dark:#0F141E;--ink:#141821;--mid:#433A2D;--brass:#B8893A;--brass-hi:#D2A65A;--bone:#F1EEE8;--form-bg:#08090f}
html,body{height:100%;overflow:hidden;font-family:'Archivo',system-ui,sans-serif;color:var(--bone);background:var(--form-bg)}

/* ── layout ── */
.page{display:flex;height:100vh;width:100vw}

/* left image panel */
.pl{flex:0 0 56%;position:relative;overflow:hidden}
@media(max-width:900px){.pl{flex:0 0 42%}}
@media(max-width:640px){.pl{position:fixed;inset:0;z-index:0;flex:none}}

.bg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;object-position:center;
  animation:kb 22s ease-in-out infinite alternate;will-change:transform}
@keyframes kb{from{transform:scale(1) translate(0,0)}to{transform:scale(1.07) translate(-1.5%,-.8%)}}

.ov{position:absolute;inset:0;
  background:linear-gradient(to right,rgba(8,9,15,.55) 0%,rgba(8,9,15,.1) 100%),
             linear-gradient(to top,rgba(8,9,15,.92) 0%,rgba(8,9,15,.0) 55%)}

/* vertical rule on image */
.vr{position:absolute;top:0;bottom:0;right:0;width:1px;
  background:linear-gradient(to bottom,transparent,rgba(184,137,58,.35) 20%,rgba(184,137,58,.35) 80%,transparent)}

/* brand block */
.brand{position:absolute;bottom:0;left:0;right:0;padding:2.75rem 3rem;overflow:hidden}
.br{height:1px;width:0;background:var(--brass);animation:bw 1s cubic-bezier(.22,1,.36,1) .3s forwards;margin-bottom:1.4rem}
@keyframes bw{to{width:72px}}
.bn{font-stretch:125%;font-weight:900;font-size:clamp(2rem,4.2vw,3.5rem);letter-spacing:.06em;
  text-transform:uppercase;line-height:.95;color:var(--bone);
  opacity:0;transform:translateX(-28px);animation:sx 1s cubic-bezier(.22,1,.36,1) .42s forwards}
@keyframes sx{to{opacity:1;transform:translateX(0)}}
.bt{font-family:'Instrument Serif',serif;font-style:italic;font-size:clamp(.95rem,1.6vw,1.2rem);
  color:rgba(241,238,232,.5);margin-top:.6rem;
  opacity:0;transform:translateX(-18px);animation:sx 1s cubic-bezier(.22,1,.36,1) .56s forwards}
.bbadge{display:inline-flex;align-items:center;gap:.45rem;margin-top:1.1rem;
  font-stretch:125%;font-size:.62rem;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--brass);
  opacity:0;animation:fi .8s ease .9s forwards}
@keyframes fi{to{opacity:1}}
.bbadge svg{flex-shrink:0}

/* floating particles on image */
.pt{position:absolute;border-radius:50%;background:var(--brass);opacity:0;animation:ptf 6s ease-in-out infinite}
.pt1{width:3px;height:3px;top:30%;left:25%;animation-delay:0s}
.pt2{width:2px;height:2px;top:55%;left:60%;animation-delay:1.8s}
.pt3{width:4px;height:4px;top:70%;left:40%;animation-delay:3.4s}
@keyframes ptf{0%,100%{opacity:0;transform:translateY(0)}50%{opacity:.4;transform:translateY(-12px)}}

/* right form panel */
.pr{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:center;
  padding:2.5rem 3rem;overflow-y:auto;position:relative;z-index:1}
@media(max-width:640px){
  .pr{background:rgba(8,9,15,.88);backdrop-filter:blur(18px);
    position:relative;z-index:2;padding:2rem 1.5rem;min-height:100vh}
}

.fw{width:100%;max-width:360px}

/* form heading */
.fh{font-stretch:125%;font-weight:900;font-size:clamp(1.5rem,2.8vw,2.1rem);letter-spacing:.05em;
  text-transform:uppercase;color:var(--bone);
  opacity:0;transform:translateY(14px);animation:up .65s ease .1s forwards}
.fs{font-family:'Instrument Serif',serif;font-style:italic;font-size:.95rem;
  color:rgba(241,238,232,.38);margin:.25rem 0 1.4rem;
  opacity:0;transform:translateY(10px);animation:up .65s ease .18s forwards}
.fr{height:1px;background:linear-gradient(to right,var(--brass),rgba(184,137,58,.0));
  margin-bottom:1.4rem;
  opacity:0;animation:up .5s ease .28s forwards}
@keyframes up{to{opacity:1;transform:translateY(0)}}

/* fields */
.field{position:relative;margin-bottom:.85rem;
  opacity:0;transform:translateY(10px);animation:up .55s ease forwards}
.f1{animation-delay:.34s}.f2{animation-delay:.42s}.f3{animation-delay:.5s}
.field input{
  width:100%;background:rgba(255,255,255,.04);
  border:1px solid rgba(241,238,232,.1);border-radius:3px;
  padding:1.2rem 1rem .48rem;color:var(--bone);
  font-family:'Archivo',sans-serif;font-size:.9375rem;outline:none;
  transition:border-color .22s,background .22s}
.field input::placeholder{opacity:0}
.field input:focus{border-color:var(--brass);background:rgba(184,137,58,.07)}
.field label{position:absolute;left:1rem;top:50%;transform:translateY(-50%);
  font-stretch:125%;font-weight:700;font-size:.7rem;letter-spacing:.05em;text-transform:uppercase;
  color:rgba(241,238,232,.32);pointer-events:none;transition:all .2s}
.field input:focus+label,.field input:not(:placeholder-shown)+label{
  top:.4rem;transform:none;font-size:.56rem;color:var(--brass)}

/* button */
.ba{width:100%;background:var(--brass);color:var(--ink);border:none;border-radius:3px;
  padding:.82rem 1.5rem;font-family:'Archivo',sans-serif;font-stretch:125%;font-weight:700;
  font-size:.78rem;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;
  transition:background .28s,transform .22s;position:relative;overflow:hidden;
  opacity:0;transform:translateY(10px);animation:up .55s ease .58s forwards}
.ba::after{content:'';position:absolute;inset:0;
  background:linear-gradient(135deg,rgba(255,255,255,.18),transparent 55%);opacity:0;transition:opacity .25s}
.ba:hover:not(:disabled){background:var(--brass-hi);transform:translateY(-2px)}.ba:hover:not(:disabled)::after{opacity:1}
.ba:disabled{opacity:.5;cursor:not-allowed}

/* spinner */
.sp{display:inline-block;width:12px;height:12px;border:1.5px solid var(--ink);border-top-color:transparent;
  border-radius:50%;animation:rot .5s linear infinite;vertical-align:middle;margin-right:.35rem}
@keyframes rot{to{transform:rotate(360deg)}}

/* error */
#msg{min-height:1em;margin-top:.5rem;font-size:.77rem;color:#ff7070;text-align:center;
  opacity:0;transform:translateY(8px);animation:up .5s ease .66s forwards}

/* footer link */
.fl{margin-top:1rem;text-align:center;font-size:.77rem;color:rgba(241,238,232,.32);
  opacity:0;animation:fi .8s ease .72s forwards}
.fl a{color:var(--brass-hi);text-decoration:none;font-stretch:125%;font-weight:700;
  letter-spacing:.04em;transition:color .2s}
.fl a:hover{color:var(--bone)}

/* ghost button for success */
.bg2{display:inline-block;background:transparent;color:var(--brass-hi);
  border:1px solid rgba(184,137,58,.4);border-radius:3px;
  padding:.72rem 1.4rem;font-family:'Archivo',sans-serif;font-stretch:125%;font-weight:700;
  font-size:.77rem;letter-spacing:.06em;text-transform:uppercase;text-decoration:none;
  cursor:pointer;transition:border-color .22s,color .22s,transform .2s}
.bg2:hover{border-color:var(--brass-hi);color:var(--bone);transform:translateY(-2px)}

/* success state */
.sv{display:none;text-align:center;padding:.5rem 0;animation:up .5s ease forwards}
.ck{width:52px;height:52px;border:1.5px solid var(--brass);border-radius:50%;
  display:flex;align-items:center;justify-content:center;margin:0 auto 1rem;
  animation:pop .55s cubic-bezier(.34,1.56,.64,1) forwards}
@keyframes pop{from{transform:scale(0);opacity:0}to{transform:scale(1);opacity:1}}
.st{font-stretch:125%;font-weight:900;font-size:1.05rem;letter-spacing:.06em;
  text-transform:uppercase;margin-bottom:.3rem}
.ss{font-family:'Instrument Serif',serif;font-style:italic;
  color:rgba(241,238,232,.45);font-size:.92rem;margin-bottom:1.2rem}
`;

// Shared Google Fonts import
const AUTH_FONTS_TAG = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Archivo:ital,wdth,wght@0,125,700;0,125,800;0,125,900&family=Instrument+Serif:ital@1&display=swap" rel="stylesheet">`;

// Dark city-at-night photo from Unsplash (Luca Bravo, free to use).
const IMG_SRC = "https://images.unsplash.com/photo-1486325212027-8081e485255e?w=1400&q=85&fit=crop";

// OAuth consent page. Called after sign-in when Claude (or any MCP client)
// requests access. Calls POST /api/auth/oauth2/consent with { accept, oauth_query }
// and follows the redirect URL returned in the JSON response.
const CONSENT_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize Access — Stockroom</title>
${AUTH_FONTS_TAG}
<style>${AUTH_CSS}
.scope-list{list-style:none;margin:.9rem 0 1.4rem;display:flex;flex-direction:column;gap:.45rem}
.scope-list li{display:flex;align-items:center;gap:.6rem;font-size:.83rem;color:rgba(241,238,232,.55)}
.scope-list li::before{content:'';flex-shrink:0;width:6px;height:6px;border-radius:50%;background:var(--brass)}
.client-box{display:flex;align-items:center;gap:.75rem;padding:.7rem .9rem;
  background:rgba(184,137,58,.07);border:1px solid rgba(184,137,58,.18);border-radius:4px;margin-bottom:1.2rem}
.client-icon{width:32px;height:32px;border-radius:50%;background:rgba(184,137,58,.15);
  display:flex;align-items:center;justify-content:center;flex-shrink:0}
.client-name{font-stretch:125%;font-weight:700;font-size:.82rem;letter-spacing:.04em;color:var(--bone)}
.client-url{font-size:.68rem;color:rgba(241,238,232,.32);font-family:monospace;
  margin-top:.1rem;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:220px}
.btn-row{display:flex;gap:.6rem;margin-top:.4rem}
.btn-row .ba{flex:1}
.ba-deny{flex:1;background:transparent;color:rgba(241,238,232,.45);border:1px solid rgba(241,238,232,.12);
  border-radius:3px;padding:.82rem;font-family:'Archivo',sans-serif;font-stretch:125%;font-weight:700;
  font-size:.78rem;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;
  transition:border-color .22s,color .22s;opacity:0;animation:up .55s ease .62s forwards}
.ba-deny:hover{border-color:rgba(241,238,232,.3);color:var(--bone)}
#err{margin-top:.5rem;font-size:.77rem;color:#ff7070;text-align:center;min-height:1em}
</style>
</head>
<body>
<div class="page">
  <div class="pl">
    <img class="bg" src="${IMG_SRC}" alt="" draggable="false">
    <div class="ov"></div>
    <div class="vr"></div>
    <div class="pt pt1"></div><div class="pt pt2"></div><div class="pt pt3"></div>
    <div class="brand">
      <div class="br"></div>
      <div class="bn">Stockroom</div>
      <div class="bt">Review before granting access.</div>
      <div class="bbadge">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
          <circle cx="5" cy="5" r="4" stroke="#B8893A" stroke-width="1"/>
          <circle cx="5" cy="5" r="1.5" fill="#B8893A"/>
        </svg>
        OAuth 2.0 / PKCE
      </div>
    </div>
  </div>

  <div class="pr">
    <div class="fw">
      <div id="main">
        <div class="fh">Authorize access</div>
        <div class="fs">An app wants to connect to your account.</div>
        <div class="fr"></div>

        <div class="client-box" style="opacity:0;animation:up .55s ease .28s forwards">
          <div class="client-icon">
            <svg width="16" height="16" fill="none" stroke="#B8893A" stroke-width="1.5" viewBox="0 0 24 24">
              <rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/>
              <rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>
            </svg>
          </div>
          <div>
            <div class="client-name" id="client-name">App</div>
            <div class="client-url" id="client-url"></div>
          </div>
        </div>

        <div style="font-stretch:125%;font-weight:700;font-size:.68rem;letter-spacing:.1em;text-transform:uppercase;
          color:rgba(241,238,232,.28);margin-bottom:.3rem;opacity:0;animation:up .5s ease .36s forwards">
          Permissions requested
        </div>
        <ul class="scope-list" id="scope-list" style="opacity:0;animation:up .5s ease .44s forwards"></ul>

        <div class="btn-row">
          <button class="ba" id="allow-btn">Allow Access</button>
          <button class="ba-deny" id="deny-btn">Deny</button>
        </div>
        <div id="err"></div>
      </div>

      <div class="sv" id="sv">
        <div class="ck">
          <svg width="22" height="22" fill="none" stroke="#B8893A" stroke-width="2" viewBox="0 0 24 24">
            <polyline points="20 6 9 17 4 12"/>
          </svg>
        </div>
        <div class="st">Access Granted</div>
        <div class="ss">Returning to the app&hellip;</div>
      </div>
    </div>
  </div>
</div>
<script>
(function(){
  const p = new URLSearchParams(location.search);

  // Client info
  const clientId = p.get('client_id') || '';
  let clientName = 'Unknown app';
  try { clientName = new URL(clientId).hostname; } catch {}
  document.getElementById('client-name').textContent = clientName;
  document.getElementById('client-url').textContent = clientId;

  // Scope labels
  const scopeMap = {
    openid: null,
    profile: 'Read your name and profile',
    email: 'Read your email address',
    offline_access: 'Stay connected between sessions',
  };
  const ul = document.getElementById('scope-list');
  (p.get('scope') || '').split(' ').forEach(s => {
    const label = scopeMap[s];
    if (label === null) return;
    const li = document.createElement('li');
    li.textContent = label !== undefined ? label : s;
    ul.appendChild(li);
  });

  async function decide(accept) {
    const allowBtn = document.getElementById('allow-btn');
    const denyBtn = document.getElementById('deny-btn');
    const err = document.getElementById('err');
    allowBtn.disabled = true; denyBtn.disabled = true;
    if (accept) allowBtn.innerHTML = '<span class="sp"></span>Authorizing…';
    err.textContent = '';
    try {
      const r = await fetch('/api/auth/oauth2/consent', {
        method: 'POST',
        // Accept: application/json is required — without it Better Auth returns a
        // real 302 that fetch would follow cross-origin and yield HTML.
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        credentials: 'same-origin',
        redirect: 'follow',
        body: JSON.stringify({ accept, oauth_query: location.search }),
      });
      const text = await r.text();
      let data;
      try { data = JSON.parse(text); }
      catch { throw new Error('Server returned ' + r.status + ' (' + (r.headers.get('content-type') || '?') + '): ' + text.slice(0, 160)); }
      if (!r.ok) throw new Error(data.message || data.error_description || data.error || ('Request failed (' + r.status + ')'));
      if (data.redirect && data.url) {
        if (accept) {
          document.getElementById('main').style.display = 'none';
          document.getElementById('sv').style.display = 'block';
        }
        setTimeout(() => { location.href = data.url; }, accept ? 800 : 0);
      } else {
        throw new Error('Unexpected response from server');
      }
    } catch(e) {
      err.textContent = e.message;
      allowBtn.disabled = false; denyBtn.disabled = false;
      allowBtn.textContent = 'Allow Access';
    }
  }

  document.getElementById('allow-btn').addEventListener('click', () => decide(true));
  document.getElementById('deny-btn').addEventListener('click', () => decide(false));
})();
</script>
</body>
</html>`;

const SIGN_IN_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign In — Stockroom</title>
${AUTH_FONTS_TAG}
<style>${AUTH_CSS}</style>
</head>
<body>
<div class="page">

  <!-- left: image + brand -->
  <div class="pl">
    <img class="bg" src="${IMG_SRC}" alt="" draggable="false">
    <div class="ov"></div>
    <div class="vr"></div>
    <div class="pt pt1"></div><div class="pt pt2"></div><div class="pt pt3"></div>
    <div class="brand">
      <div class="br"></div>
      <div class="bn">Stockroom</div>
      <div class="bt">Sales intelligence, properly done.</div>
      <div class="bbadge">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
          <circle cx="5" cy="5" r="4" stroke="#B8893A" stroke-width="1"/>
          <circle cx="5" cy="5" r="1.5" fill="#B8893A"/>
        </svg>
        Secure access
      </div>
    </div>
  </div>

  <!-- right: form -->
  <div class="pr">
    <div class="fw">
      <div class="fh">Welcome back</div>
      <div class="fs">Sign in to your account</div>
      <div class="fr"></div>

      <div id="fv">
        <form id="form">
          <div class="field f1">
            <input id="em" type="email" placeholder="x" autocomplete="email" required>
            <label for="em">Email address</label>
          </div>
          <div class="field f2">
            <input id="pw" type="password" placeholder="x" autocomplete="current-password" required>
            <label for="pw">Password</label>
          </div>
          <button type="submit" id="btn" class="ba">Sign In</button>
        </form>
        <div id="msg"></div>
        <div class="fl">No account? <a href="/sign-up" id="sup">Create one &rarr;</a></div>
      </div>

      <div class="sv" id="sv">
        <div class="ck">
          <svg width="22" height="22" fill="none" stroke="#B8893A" stroke-width="2" viewBox="0 0 24 24">
            <polyline points="20 6 9 17 4 12"/>
          </svg>
        </div>
        <div class="st">Signed In</div>
        <div class="ss">Returning you now&hellip;</div>
      </div>
    </div>
  </div>

</div>
<script>
  const p=new URLSearchParams(location.search),cb=p.get('callbackURL');
  if(cb)document.getElementById('sup').href='/sign-up?callbackURL='+encodeURIComponent(cb);
  document.getElementById('form').addEventListener('submit',async e=>{
    e.preventDefault();
    const btn=document.getElementById('btn'),msg=document.getElementById('msg');
    btn.disabled=true;msg.textContent='';
    btn.innerHTML='<span class="sp"></span>Signing in…';
    try{
      const r=await fetch('/api/auth/sign-in/email',{
        method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},
        credentials:'same-origin',
        body:JSON.stringify({email:document.getElementById('em').value,
          password:document.getElementById('pw').value})
      });
      if(!r.ok){
        const d=await r.json().catch(()=>({}));
        throw new Error(d.message||('Sign-in failed ('+r.status+')'));
      }
      document.getElementById('fv').style.display='none';
      document.getElementById('sv').style.display='block';
      setTimeout(()=>{location.href=cb||'/'},1300);
    }catch(err){
      msg.textContent=err.message;btn.disabled=false;btn.textContent='Sign In';
    }
  });
</script>
</body>
</html>`;

const SIGN_UP_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Create Account — Stockroom</title>
${AUTH_FONTS_TAG}
<style>${AUTH_CSS}</style>
</head>
<body>
<div class="page">

  <!-- left: image + brand -->
  <div class="pl">
    <img class="bg" src="${IMG_SRC}" alt="" draggable="false">
    <div class="ov"></div>
    <div class="vr"></div>
    <div class="pt pt1"></div><div class="pt pt2"></div><div class="pt pt3"></div>
    <div class="brand">
      <div class="br"></div>
      <div class="bn">Stockroom</div>
      <div class="bt">Join the team. Set up your account.</div>
      <div class="bbadge">
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
          <circle cx="5" cy="5" r="4" stroke="#B8893A" stroke-width="1"/>
          <circle cx="5" cy="5" r="1.5" fill="#B8893A"/>
        </svg>
        Free to start
      </div>
    </div>
  </div>

  <!-- right: form -->
  <div class="pr">
    <div class="fw">
      <div class="fh">Create account</div>
      <div class="fs">Get started in under a minute.</div>
      <div class="fr"></div>

      <div id="fv">
        <form id="form">
          <div class="field f1">
            <input id="nm" type="text" placeholder="x" autocomplete="name" required>
            <label for="nm">Full name</label>
          </div>
          <div class="field f2">
            <input id="em" type="email" placeholder="x" autocomplete="email" required>
            <label for="em">Email address</label>
          </div>
          <div class="field f3">
            <input id="pw" type="password" placeholder="x" autocomplete="new-password" minlength="8" required>
            <label for="pw">Password (8+ characters)</label>
          </div>
          <button type="submit" id="btn" class="ba">Create Account</button>
        </form>
        <div id="msg"></div>
        <div class="fl">Already have an account? <a href="/sign-in" id="sin">Sign in &rarr;</a></div>
      </div>

      <div class="sv" id="sv">
        <div class="ck">
          <svg width="22" height="22" fill="none" stroke="#B8893A" stroke-width="2" viewBox="0 0 24 24">
            <polyline points="20 6 9 17 4 12"/>
          </svg>
        </div>
        <div class="st">Account Created</div>
        <div class="ss">You&rsquo;re all set. Go ahead and sign in.</div>
        <a href="/sign-in" id="gosin" class="bg2">Go to Sign In &rarr;</a>
      </div>
    </div>
  </div>

</div>
<script>
  const p=new URLSearchParams(location.search),cb=p.get('callbackURL');
  if(cb)document.getElementById('sin').href='/sign-in?callbackURL='+encodeURIComponent(cb);
  document.getElementById('form').addEventListener('submit',async e=>{
    e.preventDefault();
    const btn=document.getElementById('btn'),msg=document.getElementById('msg');
    btn.disabled=true;msg.textContent='';
    btn.innerHTML='<span class="sp"></span>Creating…';
    try{
      const r=await fetch('/api/auth/sign-up/email',{
        method:'POST',headers:{'Content-Type':'application/json','Accept':'application/json'},
        credentials:'same-origin',
        body:JSON.stringify({name:document.getElementById('nm').value,
          email:document.getElementById('em').value,password:document.getElementById('pw').value})
      });
      if(!r.ok){
        const d=await r.json().catch(()=>({}));
        throw new Error(d.message||('Sign-up failed ('+r.status+')'));
      }
      document.getElementById('fv').style.display='none';
      const sv=document.getElementById('sv');sv.style.display='block';
      document.getElementById('gosin').href='/sign-in'+(cb?'?callbackURL='+encodeURIComponent(cb):'');
    }catch(err){
      msg.textContent=err.message;btn.disabled=false;btn.textContent='Create Account';
    }
  });
</script>
</body>
</html>`;

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const url = new URL(request.url);
		const auth = getAuth(env);

		// Better Auth handles all /api/auth/** routes: sign-in, sign-up,
		// OAuth authorize, token exchange, JWKS, well-known metadata, etc.
		if (url.pathname.startsWith("/api/auth/") || url.pathname.startsWith("/.well-known/")) {
			// Await inside the env context so the response is fully produced before
			// the context unwinds (returning the un-awaited promise can surface as an
			// opaque runtime exception during sign-up). Any real error is logged and
			// returned as a clean 500 rather than leaking a stack trace to the client.
			try {
				return await envStorage.run(env, () => auth.handler(request));
			} catch (e) {
				console.error("auth handler error:", e instanceof Error ? e.stack : String(e));
				return new Response(JSON.stringify({ message: "Authentication service error." }), {
					status: 500,
					headers: { "Content-Type": "application/json" },
				});
			}
		}

		// Sign-in, sign-up, and OAuth consent pages.
		// no-store so browsers never serve a stale copy of these pages — an old
		// cached version could submit its form natively to the wrong endpoint.
		const htmlHeaders = {
			"Content-Type": "text/html;charset=UTF-8",
			"Cache-Control": "no-store, must-revalidate",
		};
		if (url.pathname === "/sign-in") {
			return new Response(SIGN_IN_HTML, { headers: htmlHeaders });
		}
		if (url.pathname === "/sign-up") {
			return new Response(SIGN_UP_HTML, { headers: htmlHeaders });
		}
		if (url.pathname === "/consent") {
			// Render the OAuth consent page. It calls POST /api/auth/oauth2/consent
			// and follows the redirect URL that endpoint returns.
			return new Response(CONSENT_HTML, { headers: htmlHeaders });
		}

		// All /mcp requests require a valid Bearer token.
		// requireMcpAuth verifies the JWT (signature, issuer, audience, expiry)
		// and returns a 401 with the RFC 9728 WWW-Authenticate header if the
		// token is missing or invalid, so MCP clients can start the OAuth flow.
		if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
			// The audience must match the resource the mcp() plugin binds tokens to
			// (BETTER_AUTH_URL + "/mcp"). Without this, requireMcpAuth defaults the
			// audience to baseURL (no /mcp) and rejects every valid token with 401.
			const mcpResponse = await requireMcpAuth(auth, async (req, claims) => {
				const userId = claims.sub;
				if (!userId) {
					return new Response(
						JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "Token missing sub claim." }, id: null }),
						{ status: 401, headers: { "Content-Type": "application/json" } },
					);
				}

				// Resolve the tenant from D1 on every request so revocations and role
				// changes take effect immediately (not frozen at token issue time).
				// A removed member resolves to null and is refused here.
				const authCtx = await resolveTenant(env, userId);
				if (!authCtx) {
					return new Response(
						JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "No organization found for this user." }, id: null }),
						{ status: 403, headers: { "Content-Type": "application/json" } },
					);
				}

				return envStorage.run(env, () =>
					authStorage.run(authCtx, () => handler(req, env, ctx)),
				);
			}, { resource: `${env.BETTER_AUTH_URL}/mcp` })(request);

			// Better Auth's mcp plugin appends its basePath (/api/auth) to the
			// well-known URL in the WWW-Authenticate challenge, so clients get the
			// wrong resource_metadata URL. Rewrite it to the actual endpoint.
			if (mcpResponse.status === 401) {
				const wwwAuth = mcpResponse.headers.get("WWW-Authenticate");
				if (wwwAuth?.includes("resource_metadata")) {
					const correct = new URL("/.well-known/oauth-protected-resource", url.origin).href;
					const fixed = wwwAuth.replace(/resource_metadata="[^"]*"/, `resource_metadata="${correct}"`);
					const headers = new Headers(mcpResponse.headers);
					headers.set("WWW-Authenticate", fixed);
					return new Response(mcpResponse.body, { status: 401, headers });
				}
			}
			return mcpResponse;
		}

		return new Response("Not found", { status: 404 });
	},

	// The queue consumer (step 12). The SAME Worker that serves /mcp drains the
	// order-import queue (and its dead-letter queue) in the background: it reads
	// the company and user from each message's tenant envelope, re-checks the
	// user's current membership, and writes the rows to Neon idempotently. All the
	// logic lives in consumer.ts so it can be unit-tested against real Postgres.
	async queue(batch: MessageBatch<ImportMessage>, env: Env): Promise<void> {
		await handleQueue(batch, env);
	},
} satisfies ExportedHandler<Env, ImportMessage>;
