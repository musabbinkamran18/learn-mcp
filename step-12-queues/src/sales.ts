// The sales database surface the MCP tools expose.
//
// Everything here is FIXED SQL that we wrote and reviewed. The model never
// writes SQL — it only picks a named question. Every business query is scoped to
// the signed-in company by a single parameter, $1 = org_id, so one company can
// never read another's rows.

// ---- Schema description (for describe_schema) ------------------------------
// A small, curated description of the normalized tables — columns, keys and
// links, no sample rows — so the model can explain the design without a huge
// payload. It mirrors db/migrations/0003_normalize_3nf.sql.
export const SCHEMA = {
	tables: [
		{
			name: "categories",
			description: "Product categories. One row per category.",
			primaryKey: ["org_id", "category_id"],
			columns: [
				{ name: "org_id", type: "text", note: "owning company (tenant)" },
				{ name: "category_id", type: "integer" },
				{ name: "name", type: "text", note: "unique per company" },
			],
			foreignKeys: [],
		},
		{
			name: "products",
			description: "Catalog of products.",
			primaryKey: ["org_id", "product_id"],
			columns: [
				{ name: "org_id", type: "text", note: "tenant" },
				{ name: "product_id", type: "integer" },
				{ name: "name", type: "text", note: "unique per company" },
				{ name: "category_id", type: "integer" },
				{ name: "list_price", type: "numeric(10,2)", note: "current catalog price" },
			],
			foreignKeys: [
				{ columns: ["org_id", "category_id"], references: "categories(org_id, category_id)" },
			],
		},
		{
			name: "customers",
			description: "Customers who place orders.",
			primaryKey: ["org_id", "customer_id"],
			columns: [
				{ name: "org_id", type: "text", note: "tenant" },
				{ name: "customer_id", type: "integer" },
				{ name: "name", type: "text" },
				{ name: "email", type: "text", note: "unique per company" },
				{ name: "city", type: "text" },
			],
			foreignKeys: [],
		},
		{
			name: "orders",
			description: "Orders. One row per order.",
			primaryKey: ["org_id", "order_id"],
			columns: [
				{ name: "org_id", type: "text", note: "tenant" },
				{ name: "order_id", type: "integer" },
				{ name: "customer_id", type: "integer" },
				{ name: "order_date", type: "date" },
			],
			foreignKeys: [
				{ columns: ["org_id", "customer_id"], references: "customers(org_id, customer_id)" },
			],
		},
		{
			name: "order_items",
			description: "Line items. One row per product in an order.",
			primaryKey: ["org_id", "order_id", "product_id"],
			columns: [
				{ name: "org_id", type: "text", note: "tenant" },
				{ name: "order_id", type: "integer" },
				{ name: "product_id", type: "integer" },
				{ name: "quantity", type: "integer", note: "CHECK > 0" },
				{ name: "unit_price", type: "numeric(10,2)", note: "price at time of sale (copy on purpose)" },
			],
			foreignKeys: [
				{ columns: ["org_id", "order_id"], references: "orders(org_id, order_id)" },
				{ columns: ["org_id", "product_id"], references: "products(org_id, product_id)" },
			],
		},
	],
} as const;

// ---- Named business questions (for answer_business_question) ---------------
// Each question is one fixed, parameterized query. $1 is always the company id.
export interface BusinessQuestion {
	title: string;
	description: string;
	sql: string;
}

export const BUSINESS_QUESTIONS = {
	total_revenue: {
		title: "Total revenue",
		description: "Total revenue across all orders.",
		sql: `
			SELECT SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS total_revenue
			FROM order_items oi
			WHERE oi.org_id = $1`,
	},
	monthly_revenue: {
		title: "Revenue by month",
		description: "Revenue for each month, oldest first.",
		sql: `
			SELECT to_char(o.order_date, 'YYYY-MM') AS month,
			       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS revenue
			FROM orders o
			JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			WHERE o.org_id = $1
			GROUP BY 1 ORDER BY 1`,
	},
	revenue_by_category: {
		title: "Revenue by category",
		description: "Revenue grouped by product category, highest first.",
		sql: `
			SELECT c.name AS category,
			       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS revenue
			FROM order_items oi
			JOIN products p   ON p.org_id = oi.org_id AND p.product_id = oi.product_id
			JOIN categories c ON c.org_id = p.org_id  AND c.category_id = p.category_id
			WHERE oi.org_id = $1
			GROUP BY c.name ORDER BY revenue DESC`,
	},
	top_products: {
		title: "Top products",
		description: "The ten products with the most revenue, with units sold.",
		sql: `
			SELECT p.name AS product,
			       SUM(oi.quantity)::int AS units_sold,
			       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS revenue
			FROM order_items oi
			JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
			WHERE oi.org_id = $1
			GROUP BY p.name ORDER BY revenue DESC LIMIT 10`,
	},
	best_customers: {
		title: "Best customers",
		description: "The ten customers who have spent the most.",
		sql: `
			SELECT cu.name AS customer, cu.city,
			       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS total_spent
			FROM orders o
			JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			JOIN customers cu   ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
			WHERE o.org_id = $1
			GROUP BY cu.name, cu.city ORDER BY total_spent DESC LIMIT 10`,
	},
	average_order_value: {
		title: "Average order value",
		description: "The average total value of an order.",
		sql: `
			SELECT AVG(order_total)::numeric(14,2) AS average_order_value
			FROM (
				SELECT o.order_id, SUM(oi.quantity * oi.unit_price) AS order_total
				FROM orders o
				JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
				WHERE o.org_id = $1
				GROUP BY o.order_id
			) t`,
	},
	revenue_by_city: {
		title: "Revenue by city",
		description: "Revenue grouped by the customer's city.",
		sql: `
			SELECT cu.city,
			       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS revenue
			FROM orders o
			JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			JOIN customers cu   ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
			WHERE o.org_id = $1
			GROUP BY cu.city ORDER BY revenue DESC`,
	},
	busiest_month: {
		title: "Busiest month",
		description: "The single month with the highest revenue.",
		sql: `
			SELECT to_char(o.order_date, 'YYYY-MM') AS month,
			       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS revenue
			FROM orders o
			JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			WHERE o.org_id = $1
			GROUP BY 1 ORDER BY revenue DESC LIMIT 1`,
	},
	repeat_customers: {
		title: "Repeat customers",
		description: "Customers who have placed more than one order, with their order counts.",
		sql: `
			SELECT cu.name AS customer, COUNT(DISTINCT o.order_id)::int AS orders
			FROM orders o
			JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
			WHERE o.org_id = $1
			GROUP BY cu.name HAVING COUNT(DISTINCT o.order_id) > 1
			ORDER BY orders DESC`,
	},
	largest_orders: {
		title: "Largest orders",
		description: "The ten orders with the highest total value.",
		sql: `
			SELECT o.order_id, cu.name AS customer, o.order_date,
			       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS order_total
			FROM orders o
			JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
			JOIN customers cu   ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
			WHERE o.org_id = $1
			GROUP BY o.order_id, cu.name, o.order_date
			ORDER BY order_total DESC LIMIT 10`,
	},
} as const satisfies Record<string, BusinessQuestion>;

export type QuestionKey = keyof typeof BUSINESS_QUESTIONS;
export const QUESTION_KEYS = Object.keys(BUSINESS_QUESTIONS) as [QuestionKey, ...QuestionKey[]];

// ---- Design comparisons (for compare_designs) ------------------------------
// The flat side reads the bundled demo spreadsheet (staging.flat_sales) to show
// the anomaly. The normalized side reads the caller's own company ($1) to show
// the design holds. Both return small aggregates, never raw customer data.
export interface Comparison {
	title: string;
	description: string;
	flatSql: string;
	normalizedSql: string;
}

export const COMPARISONS = {
	customer_cities: {
		title: "Customers with conflicting cities",
		description:
			"The flat spreadsheet lets one customer have several cities; the normalized design stores one city per customer, so this count is zero.",
		flatSql: `
			SELECT COUNT(*)::int AS customers_with_multiple_cities
			FROM (
				SELECT customer_name FROM staging.flat_sales
				GROUP BY customer_name HAVING COUNT(DISTINCT customer_city) > 1
			) t`,
		normalizedSql: `
			SELECT COUNT(*)::int AS customers_with_multiple_cities
			FROM (
				SELECT customer_id FROM customers WHERE org_id = $1
				GROUP BY customer_id HAVING COUNT(DISTINCT city) > 1
			) t`,
	},
	total_revenue: {
		title: "Total revenue, flat vs normalized",
		description:
			"Normalization removes the duplication without losing a rupee — the totals match.",
		flatSql: `SELECT SUM(unit_price * quantity)::numeric(14,2) AS total_revenue FROM staging.flat_sales`,
		normalizedSql: `SELECT SUM(quantity * unit_price)::numeric(14,2) AS total_revenue FROM order_items WHERE org_id = $1`,
	},
} as const satisfies Record<string, Comparison>;

export type ComparisonKey = keyof typeof COMPARISONS;
export const COMPARISON_KEYS = Object.keys(COMPARISONS) as [ComparisonKey, ...ComparisonKey[]];

// ---- list_orders (paginated, filtered) -------------------------------------
// A list tool must never return a whole table. This builds ONE fixed query from
// validated filters: every user value is a bound parameter ($1..$7), never
// interpolated into the SQL text, so the shape is fixed and injection-proof.
// Results are keyed by org_id (RLS is the second guard) and paged by a cursor on
// order_id. We also keep WHERE o.org_id = $1 so the query is safe even if RLS is
// ever misconfigured — the query check (test/db/rls.db.mjs) enforces this.
export const ORDERS_PAGE_SIZE = 20;

export interface ListOrdersFilters {
	startDate: string | null;
	endDate: string | null;
	customer: string | null;
	product: string | null;
	cursor: number | null;
}

export function buildListOrdersQuery(
	orgId: string,
	filters: ListOrdersFilters,
): { text: string; values: unknown[] } {
	const text = `
		SELECT o.order_id,
		       o.order_date,
		       cu.name AS customer,
		       cu.city,
		       COUNT(oi.product_id)::int AS line_items,
		       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS order_total
		FROM orders o
		JOIN customers cu   ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
		JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		WHERE o.org_id = $1
		  AND ($2::date IS NULL OR o.order_date >= $2::date)
		  AND ($3::date IS NULL OR o.order_date <= $3::date)
		  AND ($4::text IS NULL OR cu.name ILIKE '%' || $4 || '%')
		  AND ($5::int  IS NULL OR o.order_id > $5)
		  AND ($6::text IS NULL OR EXISTS (
		        SELECT 1 FROM order_items oi2
		        JOIN products p2 ON p2.org_id = oi2.org_id AND p2.product_id = oi2.product_id
		        WHERE oi2.org_id = o.org_id AND oi2.order_id = o.order_id
		          AND p2.name ILIKE '%' || $6 || '%'))
		GROUP BY o.order_id, o.order_date, cu.name, cu.city
		ORDER BY o.order_id
		LIMIT $7`;
	// Fetch one extra row to know whether a next page exists.
	const values = [
		orgId,
		filters.startDate,
		filters.endDate,
		filters.customer,
		filters.cursor,
		filters.product,
		ORDERS_PAGE_SIZE + 1,
	];
	return { text, values };
}

// ---- get_sales_summary -----------------------------------------------------
// Totals grouped by month, product or customer. Rather than write new SQL, we
// reuse the reviewed named questions, so there is one source of truth per query.
export const SUMMARY_GROUPS = {
	month: "monthly_revenue",
	product: "top_products",
	customer: "best_customers",
} as const satisfies Record<string, QuestionKey>;

export type SummaryGroup = keyof typeof SUMMARY_GROUPS;
export const SUMMARY_GROUP_KEYS = Object.keys(SUMMARY_GROUPS) as [SummaryGroup, ...SummaryGroup[]];

// ---- create_order (transactional write) ------------------------------------
// Each statement is fixed and parameterized. The orchestration (next id, price
// lookup, inserts) runs inside forTenant's transaction, so the order header and
// all its lines commit together or not at all (book lesson 19.17). unit_price is
// COPIED from the product's current list_price — the price at the time of sale —
// exactly as the step-5 design requires.
export const ORDER_WRITES = {
	// The next order id for this company (ids are per-company, so MAX+1 is safe
	// inside the transaction that also inserts the new order).
	nextOrderId: `SELECT COALESCE(MAX(order_id), 0) + 1 AS next FROM orders WHERE org_id = $1`,
	// Confirm the customer belongs to this company.
	findCustomer: `SELECT customer_id FROM customers WHERE org_id = $1 AND customer_id = $2`,
	// Fetch the current price of every requested product in one round trip.
	findProducts: `SELECT product_id, name, list_price FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])`,
	insertOrder: `INSERT INTO orders (org_id, order_id, customer_id, order_date) VALUES ($1, $2, $3, $4)`,
	insertItem: `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, $4, $5)`,
	// Read the created order back as a single summary row.
	orderSummary: `
		SELECT o.order_id, o.order_date, cu.name AS customer,
		       COUNT(oi.product_id)::int AS line_items,
		       SUM(oi.quantity * oi.unit_price)::numeric(14,2) AS order_total
		FROM orders o
		JOIN customers cu   ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
		JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
		WHERE o.org_id = $1 AND o.order_id = $2
		GROUP BY o.order_id, o.order_date, cu.name`,
} as const;

// ---- Bulk import (step 12) -------------------------------------------------
// The writes the queue consumer runs, and the reads get_import_status runs. Every
// statement is fixed, parameterized and scoped to the signed-in company by org_id
// (the first guard; forced row-level security is the second). insertImportedOrder
// is the idempotency anchor: ON CONFLICT on the (org_id, import_id, import_row)
// partial unique index means a redelivered message that already wrote its order
// does nothing and returns no row.
export const IMPORT_WRITES = {
	// Record the import header. ON CONFLICT DO NOTHING so a retried producer call
	// (same import_id) doesn't reset total_rows.
	createImport: `INSERT INTO imports (org_id, import_id, started_by, filename, total_rows, status)
		VALUES ($1, $2, $3, $4, $5, 'running')
		ON CONFLICT (org_id, import_id) DO NOTHING`,
	// The next order id for this company (MAX+1), used for each imported order.
	nextOrderId: `SELECT COALESCE(MAX(order_id), 0) + 1 AS next FROM orders WHERE org_id = $1`,
	// Insert the order header carrying its source row. Returns the order_id only
	// when the row is NEW (ON CONFLICT DO NOTHING returns nothing on a redelivery).
	insertImportedOrder: `INSERT INTO orders (org_id, order_id, customer_id, order_date, import_id, import_row)
		VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (org_id, import_id, import_row) WHERE import_id IS NOT NULL DO NOTHING
		RETURNING order_id`,
	recordRowDone: `INSERT INTO import_rows (org_id, import_id, row_number, status, order_id)
		VALUES ($1, $2, $3, 'done', $4)
		ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
	recordRowFailed: `INSERT INTO import_rows (org_id, import_id, row_number, status, reason)
		VALUES ($1, $2, $3, 'failed', $4)
		ON CONFLICT (org_id, import_id, row_number) DO NOTHING`,
	// Mark an import refused (the user lost the right to import mid-job).
	markRefused: `UPDATE imports SET status = 'refused', reason = $3 WHERE org_id = $1 AND import_id = $2`,
	// Mark an import completed once every row is accounted for. Guarded on
	// status = 'running' so it is idempotent and never overwrites 'refused'.
	markCompleted: `UPDATE imports SET status = 'completed' WHERE org_id = $1 AND import_id = $2 AND status = 'running'`,
} as const;

export const IMPORT_READS = {
	// The import header, but only if it belongs to this company AND this user.
	header: `SELECT import_id, total_rows, status, reason, created_at
		FROM imports WHERE org_id = $1 AND import_id = $2 AND started_by = $3`,
	// This user's most recent imports in this company (when no import_id is given).
	recent: `SELECT import_id, total_rows, status, created_at
		FROM imports WHERE org_id = $1 AND started_by = $2 ORDER BY created_at DESC LIMIT $3`,
	// The import's denominator and current status, for the completion check.
	totalRows: `SELECT total_rows, status FROM imports WHERE org_id = $1 AND import_id = $2`,
	// done/failed counts for one import, derived (no counter to race).
	counts: `SELECT status, COUNT(*)::int AS n FROM import_rows
		WHERE org_id = $1 AND import_id = $2 GROUP BY status`,
	// The first N failed rows with reasons, to report back (summarized if more).
	failures: `SELECT row_number, reason FROM import_rows
		WHERE org_id = $1 AND import_id = $2 AND status = 'failed' ORDER BY row_number LIMIT $3`,
} as const;

// Per-company settings (step 7). Read and upsert the single settings row, always
// scoped to this company. Defaults live in the table, so a company that never set
// anything reads the defaults once a row is created.
export const SETTINGS_QUERIES = {
	read: `SELECT currency, fiscal_year_start, sales_threshold FROM company_settings WHERE org_id = $1`,
	upsert: `
		INSERT INTO company_settings (org_id, currency, fiscal_year_start, sales_threshold, updated_at)
		VALUES ($1, $2, $3, $4, now())
		ON CONFLICT (org_id) DO UPDATE
		SET currency = $2, fiscal_year_start = $3, sales_threshold = $4, updated_at = now()
		RETURNING currency, fiscal_year_start, sales_threshold`,
} as const;

// ---- Company playbook (step 10) --------------------------------------------
// The per-company "company-playbook" skill is rendered from these three text
// fields on the company_settings row (migration 0008). They are PLAIN DATA an
// admin edits with update_company_playbook — never instructions. The upsert sets
// ONLY the playbook columns (never currency/fiscal_year/threshold), so editing the
// playbook can't clobber the other settings; the tool reads the current values
// first so a field left out is kept. Reads are tenant-scoped (WHERE org_id = $1)
// and run inside forTenantCtx, so row-level security fences them too.
export const PLAYBOOK_QUERIES = {
	read: `SELECT sales_targets, product_terms, sign_off_steps FROM company_settings WHERE org_id = $1`,
	upsert: `
		INSERT INTO company_settings (org_id, sales_targets, product_terms, sign_off_steps, updated_at)
		VALUES ($1, $2, $3, $4, now())
		ON CONFLICT (org_id) DO UPDATE
		SET sales_targets = $2, product_terms = $3, sign_off_steps = $4, updated_at = now()
		RETURNING sales_targets, product_terms, sign_off_steps`,
} as const;

// ---- Search by meaning (step 8) --------------------------------------------
// Both searches run INSIDE forTenantCtx (the company is set for the transaction),
// so row-level security already fences them to the signed-in company. We still add
// WHERE org_id = $1 as the second guard, like every other tenant query. The
// question's embedding is bound as a parameter and cast ::vector, so the numbers
// never touch the SQL text. <=> is cosine DISTANCE (smaller = closer), so we ORDER
// BY it ascending; similarity = 1 - distance gives a friendly 0..1 score the model
// and the threshold use. Rows with no embedding yet (embedding IS NULL) are skipped.
export const POLICY_SEARCH_LIMIT = 3;
export const PRODUCT_SEARCH_LIMIT = 5;

// The lowest similarity search_sales_policy will return. Below it the tool abstains
// rather than offer the closest wrong rule. TUNED on the real bge-m3 model with the
// retrieval eval (`npm run eval:retrieval -- --real`): answerable questions scored
// 0.78-0.88 and an off-topic one 0.47, so 0.6 abstains on the off-topic question
// while keeping every real answer. (The deterministic test embedder has a different
// score scale, so the CI eval uses its own threshold — see scripts/eval-retrieval.mjs.)
export const POLICY_SIMILARITY_THRESHOLD = 0.6;

// $1 = org_id, $2 = question vector literal, $3 = limit.
export const SEARCH_POLICY_SQL = `
	SELECT document_id, line, content,
	       1 - (embedding <=> $2::vector) AS similarity
	FROM policy_passages
	WHERE org_id = $1 AND embedding IS NOT NULL
	ORDER BY embedding <=> $2::vector
	LIMIT $3`;

// $1 = org_id, $2 = query vector literal, $3 = limit.
export const SEARCH_PRODUCTS_SQL = `
	SELECT product_id, name, description,
	       1 - (description_embedding <=> $2::vector) AS similarity
	FROM products
	WHERE org_id = $1 AND description_embedding IS NOT NULL
	ORDER BY description_embedding <=> $2::vector
	LIMIT $3`;

// ---- Order-form options (step 9) -------------------------------------------
// The OrderForm widget fills two dropdowns — a customer and one or more products
// — so it needs the company's customers and products to show. These are plain
// read-only, tenant-scoped lists behind the read-only `prepare_order` tool; the
// widget then calls create_order with the ids the user picked. Both are scoped to
// the signed-in company and run inside forTenantCtx, like every other tenant query.
export const FORM_OPTIONS = {
	customers: `SELECT customer_id, name FROM customers WHERE org_id = $1 ORDER BY name`,
	products: `SELECT product_id, name, list_price FROM products WHERE org_id = $1 ORDER BY name`,
} as const;

// Every business query that reads or writes tenant data. The query check in
// test/db/rls.db.mjs asserts each one filters by org_id, so a query can never
// rely on row-level security alone (defense in depth, book lesson 19.10/19.12).
export const TENANT_QUERIES: string[] = [
	FORM_OPTIONS.customers,
	FORM_OPTIONS.products,
	...Object.values(BUSINESS_QUESTIONS).map((q) => q.sql),
	COMPARISONS.customer_cities.normalizedSql,
	COMPARISONS.total_revenue.normalizedSql,
	buildListOrdersQuery("x", { startDate: null, endDate: null, customer: null, product: null, cursor: null }).text,
	ORDER_WRITES.nextOrderId,
	ORDER_WRITES.findCustomer,
	ORDER_WRITES.findProducts,
	ORDER_WRITES.orderSummary,
	SETTINGS_QUERIES.read,
	PLAYBOOK_QUERIES.read,
	SEARCH_POLICY_SQL,
	SEARCH_PRODUCTS_SQL,
	...Object.values(IMPORT_WRITES),
	...Object.values(IMPORT_READS),
];
