// SalesChart — renders get_sales_summary as a bar chart inside the chat.
// Linked to get_sales_summary via _meta.ui.resourceUri on the server.
//
// The summary rows differ by groupBy (month → {month, revenue}, product →
// {product, units_sold, revenue}, customer → {customer, city, total_spent}), so
// toChartData() picks the label and value columns generically (see data.ts).
// The bars are plain SVG — no chart library — which keeps the bundle small and
// portable across clients.
import { useWidget, mount, Center, ErrorBox, money } from "./shared/host.tsx";
import { deriveState, toChartData } from "./shared/data.ts";

function SalesChart() {
	const { result } = useWidget("SalesChart");
	const chart = toChartData(result?.structuredContent);
	const state = deriveState(result, chart?.bars.length ?? 0);

	if (state.status === "loading") return <Center>Loading summary…</Center>;
	if (state.status === "error") return <ErrorBox>{state.message}</ErrorBox>;
	if (state.status === "empty" || !chart) return <Center>No data to chart.</Center>;

	const max = Math.max(...chart.bars.map((d) => d.value), 0);
	const barH = 28;
	const gap = 8;
	const labelW = 120;
	const valueW = 90;
	const chartW = 260;
	const height = chart.bars.length * (barH + gap);

	return (
		<div className="card">
			<div className="chart-title">{chart.title}</div>
			<svg
				width="100%"
				viewBox={`0 0 ${labelW + chartW + valueW} ${height}`}
				role="img"
				aria-label={chart.title}
			>
				{chart.bars.map((d, i) => {
					const y = i * (barH + gap);
					const w = max > 0 ? Math.max(2, (d.value / max) * chartW) : 2;
					return (
						<g key={d.label + i}>
							<text x={0} y={y + barH / 2} dominantBaseline="middle" className="svg-label">
								{d.label}
							</text>
							<rect x={labelW} y={y} width={w} height={barH} rx={4} className="svg-bar" />
							<text x={labelW + w + 6} y={y + barH / 2} dominantBaseline="middle" className="svg-value">
								{money(d.value)}
							</text>
						</g>
					);
				})}
			</svg>
		</div>
	);
}

mount(SalesChart);
