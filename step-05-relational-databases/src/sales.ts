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
