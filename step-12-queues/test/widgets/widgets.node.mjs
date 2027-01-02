// Widget tests — run on every `npm test`, before anyone opens Claude or ChatGPT.
// Two parts:
//  1. The pure data/state logic each widget uses (loading / empty / error / full,
//     and the generic chart column picking), fed sample tool results.
//  2. A wiring check over the built output: every ui:// a tool points to has a
//     matching resource HTML, and each HTML is self-contained (no external URLs),
//     which is what the sandbox CSP and portability require.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
	money,
	deriveState,
	toOrders,
	toChartData,
	toFormOptions,
} from "../../widgets/shared/data.ts";
import { WIDGET_HTML } from "../../src/widgets/generated.ts";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "..", "..");

// ---- money ----
test("money groups thousands and keeps two decimals; passes text through", () => {
	assert.equal(money("1234.5"), "1,234.50");
	assert.equal(money(0), "0.00");
	assert.equal(money("not-a-number"), "not-a-number");
});

// ---- the four states ----
test("deriveState covers loading, error, empty and ready", () => {
	assert.equal(deriveState(undefined, 0).status, "loading");
	assert.equal(deriveState({ isError: true, content: [{ type: "text", text: "boom" }] }, 0).status, "error");
	assert.deepEqual(deriveState({ isError: true, content: [{ type: "text", text: "boom" }] }, 0), {
		status: "error",
		message: "boom",
	});
	assert.equal(deriveState({ structuredContent: {} }, 0).status, "empty");
	assert.equal(deriveState({ structuredContent: {} }, 3).status, "ready");
});

// ---- orders table ----
test("toOrders returns the orders array, or [] when absent", () => {
	assert.equal(toOrders({ orders: [{ order_id: 1 }] }).length, 1);
	assert.deepEqual(toOrders({}), []);
	assert.deepEqual(toOrders(undefined), []);
});

// ---- sales chart: generic label/value picking across the three group-bys ----
test("toChartData picks revenue by month", () => {
	const chart = toChartData({ title: "Revenue by month", rows: [{ month: "2026-01", revenue: 100 }, { month: "2026-02", revenue: 250 }] });
	assert.equal(chart.title, "Revenue by month");
	assert.deepEqual(chart.bars, [{ label: "2026-01", value: 100 }, { label: "2026-02", value: 250 }]);
});

test("toChartData picks revenue (not units_sold) for top products", () => {
	const chart = toChartData({ rows: [{ product: "Cling Film", units_sold: 40, revenue: 900 }] });
	assert.deepEqual(chart.bars, [{ label: "Cling Film", value: 900 }]);
});

test("toChartData uses total_spent and the name label for best customers", () => {
	const chart = toChartData({ rows: [{ customer: "Noor Traders", city: "Karachi", total_spent: 1500 }] });
	assert.deepEqual(chart.bars, [{ label: "Noor Traders", value: 1500 }]);
});

test("toChartData returns null for empty rows", () => {
	assert.equal(toChartData({ rows: [] }), null);
	assert.equal(toChartData(undefined), null);
});

// ---- order form ----
test("toFormOptions returns customers and products, or [] when absent", () => {
	const o = toFormOptions({ customers: [{ customer_id: 1, name: "A" }], products: [{ product_id: 2, name: "B", list_price: "9.00" }] });
	assert.equal(o.customers.length, 1);
	assert.equal(o.products.length, 1);
	assert.deepEqual(toFormOptions(undefined), { customers: [], products: [] });
});

// ---- built output: self-contained and wired ----
const EXPECTED_URIS = [
	"ui://widgets/orders-table.html",
	"ui://widgets/sales-chart.html",
	"ui://widgets/order-form.html",
];

test("every expected widget is built and self-contained", () => {
	for (const uri of EXPECTED_URIS) {
		const html = WIDGET_HTML[uri];
		assert.ok(html, `missing built HTML for ${uri}`);
		assert.match(html, /<div id="root">/, `${uri} has no #root`);
		assert.match(html, /<script>/, `${uri} has no inline script`);
		// Portable + CSP-safe: the HTML shell (ignoring the inlined JS bundle, whose
		// own strings may contain URLs) pulls NO external origin — no remote script,
		// stylesheet, image or font. Everything the widget needs is inlined.
		const shell = html.replace(/<script>[\s\S]*<\/script>/, "<script></script>");
		assert.doesNotMatch(shell, /https?:\/\//, `${uri} shell references an external URL`);
		assert.doesNotMatch(shell, /<script[^>]+src=/, `${uri} loads an external script`);
		assert.doesNotMatch(shell, /<link\b/, `${uri} loads an external stylesheet`);
	}
});

test("every tool's _meta.ui.resourceUri has a matching built resource", async () => {
	const src = await readFile(join(root, "src", "index.ts"), "utf8");
	const referenced = [...src.matchAll(/resourceUri:\s*"(ui:\/\/[^"]+)"/g)].map((m) => m[1]);
	assert.ok(referenced.length >= 3, "expected at least three widget-linked tools");
	for (const uri of referenced) {
		assert.ok(WIDGET_HTML[uri], `tool points at ${uri} but no resource was built/registered for it`);
	}
});
