// OrderForm — an order-entry screen inside the chat. Linked to the read-only
// `prepare_order` tool, which returns this company's customers and products for
// the dropdowns. When the user submits, the widget calls `create_order` back
// through the host with app.callServerTool — the classic widget → server path.
//
// Security note (exam topic): the widget is a convenience, not the guard. The
// server re-checks the caller's company and role on the create_order call, so a
// direct call that skips this form is fenced exactly the same way.
import { useState } from "react";
import { useWidget, mount, Center, ErrorBox, money } from "./shared/host.tsx";
import { deriveState, toFormOptions } from "./shared/data.ts";

type Line = { productId: number; quantity: number };

type CreatedOrder = {
	order_id: number;
	order_date: string;
	customer: string;
	line_items: number;
	order_total: string;
};

function OrderForm() {
	const { app, result } = useWidget("OrderForm");
	const [customerId, setCustomerId] = useState<number | null>(null);
	const [lines, setLines] = useState<Line[]>([{ productId: 0, quantity: 1 }]);
	const [submitting, setSubmitting] = useState(false);
	const [outcome, setOutcome] = useState<{ ok: boolean; message: string } | null>(null);

	const { customers, products } = toFormOptions(result?.structuredContent);
	// The form is usable only when there is at least one customer AND one product.
	const state = deriveState(result, Math.min(customers.length, products.length));

	if (state.status === "loading") return <Center>Loading order form…</Center>;
	if (state.status === "error") return <ErrorBox>{state.message}</ErrorBox>;
	if (state.status === "empty") return <Center>No customers or products to order yet.</Center>;

	const priceOf = (id: number): string => products.find((p) => p.product_id === id)?.list_price ?? "0";
	const total = lines.reduce((sum, l) => sum + Number(priceOf(l.productId)) * l.quantity, 0);
	const ready = customerId != null && lines.every((l) => l.productId > 0 && l.quantity > 0);

	function setLine(i: number, patch: Partial<Line>): void {
		setLines((prev) => prev.map((l, j) => (j === i ? { ...l, ...patch } : l)));
	}

	async function submit(): Promise<void> {
		if (!app || !ready || customerId == null) return;
		setSubmitting(true);
		setOutcome(null);
		try {
			const res = await app.callServerTool({
				name: "create_order",
				arguments: {
					customerId,
					items: lines.map((l) => ({ productId: l.productId, quantity: l.quantity })),
				},
			});
			const order = (res.structuredContent as { order?: CreatedOrder } | undefined)?.order;
			if (res.isError || !order) {
				const text = res.content?.find((c) => c.type === "text")?.text;
				setOutcome({ ok: false, message: text ?? "Could not create the order." });
			} else {
				setOutcome({ ok: true, message: `Order #${order.order_id} created — total ${money(order.order_total)}.` });
			}
		} catch (err) {
			setOutcome({ ok: false, message: err instanceof Error ? err.message : String(err) });
		} finally {
			setSubmitting(false);
		}
	}

	if (outcome?.ok) return <div className="card status">{outcome.message}</div>;

	return (
		<div className="card form">
			<label>
				<span>Customer</span>
				<select
					value={customerId ?? ""}
					onChange={(e) => setCustomerId(e.target.value ? Number(e.target.value) : null)}
				>
					<option value="">Choose a customer…</option>
					{customers.map((c) => (
						<option key={c.customer_id} value={c.customer_id}>
							{c.name}
						</option>
					))}
				</select>
			</label>

			<div className="lines">
				<span className="lines-head">Items</span>
				{lines.map((l, i) => (
					<div className="line" key={i}>
						<select value={l.productId || ""} onChange={(e) => setLine(i, { productId: Number(e.target.value) })}>
							<option value="">Choose a product…</option>
							{products.map((p) => (
								<option key={p.product_id} value={p.product_id}>
									{p.name} ({money(p.list_price)})
								</option>
							))}
						</select>
						<input
							type="number"
							min={1}
							max={100000}
							value={l.quantity}
							onChange={(e) => setLine(i, { quantity: Math.max(1, Number(e.target.value) || 1) })}
						/>
						{lines.length > 1 && (
							<button
								className="icon"
								aria-label="Remove line"
								onClick={() => setLines((prev) => prev.filter((_, j) => j !== i))}
							>
								×
							</button>
						)}
					</div>
				))}
				<button className="link" onClick={() => setLines((prev) => [...prev, { productId: 0, quantity: 1 }])}>
					+ Add item
				</button>
			</div>

			<div className="footer">
				<span>Estimated total {money(total)}</span>
				<button onClick={submit} disabled={!ready || submitting}>
					{submitting ? "Saving…" : "Create order"}
				</button>
			</div>

			{outcome && !outcome.ok && <ErrorBox>{outcome.message}</ErrorBox>}
		</div>
	);
}

mount(OrderForm);
