// OrdersTable — renders list_orders as a scannable table inside the chat.
// Linked to list_orders via _meta.ui.resourceUri on the server. Reads the same
// structuredContent the model sees, so the table and the model agree.
//
// Two things worth noticing for the exam's topics:
//  - Customer and city are rendered as TEXT by React (never innerHTML), so a
//    name like `<img onerror=...>` shows as characters and never runs.
//  - "Load more" calls list_orders back through the host (app.callServerTool)
//    with the cursor — the widget drives a tool, the model isn't involved.
import { useState } from "react";
import { useWidget, mount, Center, ErrorBox, money } from "./shared/host.tsx";
import { deriveState, toOrders, type Order } from "./shared/data.ts";

function OrdersTable() {
	const { app, result } = useWidget("OrdersTable");
	const [extra, setExtra] = useState<Order[]>([]);
	const [cursor, setCursor] = useState<number | null>(null);
	const [loadingMore, setLoadingMore] = useState(false);
	const [cursorSeeded, setCursorSeeded] = useState(false);

	const sc = result?.structuredContent;
	const firstPage = toOrders(sc);
	const orders = [...firstPage, ...extra];
	const state = deriveState(result, orders.length);

	if (state.status === "loading") return <Center>Loading orders…</Center>;
	if (state.status === "error") return <ErrorBox>{state.message}</ErrorBox>;
	if (state.status === "empty") return <Center>No orders match.</Center>;

	// Seed the cursor from the first result once (useState initialiser can't see sc).
	if (!cursorSeeded) {
		setCursorSeeded(true);
		setCursor((sc?.nextCursor as number | null | undefined) ?? null);
	}

	async function loadMore(): Promise<void> {
		if (!app || cursor == null) return;
		setLoadingMore(true);
		try {
			const res = await app.callServerTool({ name: "list_orders", arguments: { cursor } });
			const next = res.structuredContent as { orders?: Order[]; nextCursor?: number | null } | undefined;
			setExtra((prev) => [...prev, ...(next?.orders ?? [])]);
			setCursor(next?.nextCursor ?? null);
		} catch {
			setCursor(null);
		} finally {
			setLoadingMore(false);
		}
	}

	return (
		<div className="card">
			<table>
				<thead>
					<tr>
						<th>Order</th>
						<th>Date</th>
						<th>Customer</th>
						<th>City</th>
						<th className="num">Lines</th>
						<th className="num">Total</th>
					</tr>
				</thead>
				<tbody>
					{orders.map((o) => (
						<tr key={o.order_id}>
							<td>#{o.order_id}</td>
							<td>{o.order_date}</td>
							<td>{o.customer}</td>
							<td>{o.city}</td>
							<td className="num">{o.line_items}</td>
							<td className="num">{money(o.order_total)}</td>
						</tr>
					))}
				</tbody>
			</table>
			<div className="footer">
				<span>{orders.length} orders</span>
				{cursor != null && (
					<button onClick={loadMore} disabled={loadingMore}>
						{loadingMore ? "Loading…" : "Load more"}
					</button>
				)}
			</div>
		</div>
	);
}

mount(OrdersTable);
