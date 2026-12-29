// Pure data helpers shared by the widgets, kept free of JSX so they can be unit
// tested in plain Node (the .tsx widget files can't be imported there). These
// turn a tool's structuredContent into exactly what each widget draws, and are
// where the "loading / empty / error / full" state logic lives.

export type ToolResultParams = {
	content?: Array<{ type: string; text?: string }>;
	structuredContent?: Record<string, unknown>;
	isError?: boolean;
};

export type DerivedState =
	| { status: "loading" }
	| { status: "error"; message: string }
	| { status: "empty" }
	| { status: "ready" };

// Format a numeric money string: group thousands, two decimals. The currency
// symbol stays out of the widget (the chat text carries it). Falls back to the
// raw value when it isn't a number.
export function money(value: unknown): string {
	const n = typeof value === "number" ? value : Number(value);
	if (!Number.isFinite(n)) return String(value ?? "");
	return n.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function textOf(params: ToolResultParams | undefined): string {
	return params?.content?.find((c) => c.type === "text")?.text ?? "";
}

// The state a widget should show for a given result and a count of its items.
// `params === undefined` means the host hasn't delivered a result yet (loading).
export function deriveState(params: ToolResultParams | undefined, itemCount: number): DerivedState {
	if (!params) return { status: "loading" };
	if (params.isError) return { status: "error", message: textOf(params) || "The tool reported an error." };
	if (itemCount === 0) return { status: "empty" };
	return { status: "ready" };
}

// ---- Orders table ----
export type Order = {
	order_id: number;
	order_date: string;
	customer: string;
	city: string;
	line_items: number;
	order_total: string;
};

export function toOrders(sc: Record<string, unknown> | undefined): Order[] {
	const orders = sc?.orders;
	return Array.isArray(orders) ? (orders as Order[]) : [];
}

// ---- Sales chart ----
type Row = Record<string, string | number>;

// Column names treated as the bar's numeric value, in order of preference.
export const VALUE_KEYS = ["revenue", "total_spent", "order_total", "total", "value", "amount"];

export function pickValueKey(row: Row): string | null {
	for (const k of VALUE_KEYS) if (k in row) return k;
	const numeric = Object.keys(row).filter((k) => Number.isFinite(Number(row[k])));
	return numeric.length > 0 ? numeric[numeric.length - 1] : null;
}

export function pickLabelKey(row: Row, valueKey: string | null): string | null {
	for (const k of Object.keys(row)) {
		if (k === valueKey) continue;
		if (!Number.isFinite(Number(row[k])) || k === "month") return k;
	}
	return Object.keys(row)[0] ?? null;
}

export type Bar = { label: string; value: number };

// Turn summary rows into chart bars, or null if they can't be charted.
export function toChartData(sc: Record<string, unknown> | undefined): { title: string; bars: Bar[] } | null {
	const rows = (sc?.rows as Row[] | undefined) ?? [];
	if (rows.length === 0) return null;
	const valueKey = pickValueKey(rows[0]);
	const labelKey = pickLabelKey(rows[0], valueKey);
	if (!valueKey || !labelKey) return null;
	const bars = rows.map((r) => ({ label: String(r[labelKey]), value: Number(r[valueKey]) }));
	return { title: String(sc?.title ?? "Sales summary"), bars };
}

// ---- Order form ----
export type Customer = { customer_id: number; name: string };
export type Product = { product_id: number; name: string; list_price: string };

export function toFormOptions(sc: Record<string, unknown> | undefined): {
	customers: Customer[];
	products: Product[];
} {
	return {
		customers: Array.isArray(sc?.customers) ? (sc!.customers as Customer[]) : [],
		products: Array.isArray(sc?.products) ? (sc!.products as Product[]) : [],
	};
}
