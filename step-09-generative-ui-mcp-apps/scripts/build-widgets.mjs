// Builds the React widgets into self-contained HTML documents the Worker serves
// as ui:// resources. Each widget is bundled by esbuild into ONE minified IIFE
// with React and the ext-apps runtime included (no CDN fetches — the iframe CSP
// blocks them), inlined into an HTML shell with shared CSS, and written into
// src/widgets/generated.ts as a { uri -> html } map the server imports.
//
// Run with: npm run build:widgets  (also runs automatically before build/deploy).
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const WIDGETS = [
	{ uri: "ui://widgets/orders-table.html", entry: "widgets/orders-table.tsx", title: "Orders table" },
	{ uri: "ui://widgets/sales-chart.html", entry: "widgets/sales-chart.tsx", title: "Sales chart" },
	{ uri: "ui://widgets/order-form.html", entry: "widgets/order-form.tsx", title: "Order form" },
];

// Shared CSS. Colours, fonts and radii come from the HOST's style variables
// (applied by ext-apps' useHostStyleVariables), so the widget matches the chat
// in light and dark; each var has a sensible fallback for hosts that send none.
const CSS = `
:root { color-scheme: light dark; }
* { box-sizing: border-box; }
body {
	margin: 0;
	font-family: var(--font-sans, system-ui, sans-serif);
	font-size: var(--font-text-md-size, 14px);
	color: var(--color-text-primary, #1a1a1a);
	background: transparent;
}
.card {
	background: var(--color-background-primary, #fff);
	border: var(--border-width-regular, 1px) solid var(--color-border-primary, #e3e3e3);
	border-radius: var(--border-radius-lg, 12px);
	padding: 12px 14px;
}
.status { padding: 24px; text-align: center; color: var(--color-text-secondary, #666); }
.status.error { color: var(--color-text-danger, #b42318); }
table { width: 100%; border-collapse: collapse; }
th, td { text-align: left; padding: 7px 10px; border-bottom: 1px solid var(--color-border-secondary, #eee); }
th { font-weight: var(--font-weight-semibold, 600); color: var(--color-text-secondary, #666); font-size: var(--font-text-sm-size, 12px); }
td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
tr:last-child td { border-bottom: none; }
.footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-top: 10px; color: var(--color-text-secondary, #666); font-size: var(--font-text-sm-size, 12px); }
button {
	font: inherit;
	padding: 6px 12px;
	border-radius: var(--border-radius-md, 8px);
	border: 1px solid var(--color-border-primary, #d5d5d5);
	background: var(--color-background-secondary, #f5f5f5);
	color: var(--color-text-primary, #1a1a1a);
	cursor: pointer;
}
button:disabled { opacity: 0.5; cursor: default; }
button.link { border: none; background: none; color: var(--color-text-info, #2563eb); padding: 4px 0; width: fit-content; }
button.icon { border: none; background: none; font-size: 18px; line-height: 1; padding: 0 6px; }
.chart-title { font-weight: var(--font-weight-semibold, 600); margin-bottom: 10px; }
.svg-label { font-size: 12px; fill: var(--color-text-primary, #1a1a1a); }
.svg-value { font-size: 12px; fill: var(--color-text-secondary, #666); font-variant-numeric: tabular-nums; }
.svg-bar { fill: var(--color-background-info, #2563eb); }
.form { display: flex; flex-direction: column; gap: 14px; }
.form label { display: flex; flex-direction: column; gap: 4px; }
.form label > span, .lines-head { font-size: var(--font-text-sm-size, 12px); color: var(--color-text-secondary, #666); font-weight: var(--font-weight-medium, 500); }
select, input {
	font: inherit;
	padding: 6px 8px;
	border-radius: var(--border-radius-md, 8px);
	border: 1px solid var(--color-border-primary, #d5d5d5);
	background: var(--color-background-primary, #fff);
	color: var(--color-text-primary, #1a1a1a);
}
.lines { display: flex; flex-direction: column; gap: 8px; }
.line { display: flex; gap: 8px; align-items: center; }
.line select { flex: 1; }
.line input { width: 84px; }
`;

function htmlFor(js, title) {
	// Guard against a literal </script> ever closing the inline script early.
	const safe = js.replace(/<\/script/gi, "<\\/script");
	return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${title}</title>
<style>${CSS}</style>
</head>
<body>
<div id="root"></div>
<script>${safe}</script>
</body>
</html>`;
}

const out = {};
for (const w of WIDGETS) {
	const result = await build({
		entryPoints: [join(root, w.entry)],
		bundle: true,
		format: "iife",
		minify: true,
		write: false,
		jsx: "automatic",
		target: ["es2022"],
		define: { "process.env.NODE_ENV": '"production"' },
		logLevel: "warning",
	});
	const js = result.outputFiles[0].text;
	out[w.uri] = htmlFor(js, w.title);
	const kb = Math.round(out[w.uri].length / 1024);
	console.log(`  ${w.uri}  (${kb} KB)`);
}

const ts = `// GENERATED by \`npm run build:widgets\` — do not edit by hand.
// Each value is a self-contained HTML document (React + ext-apps bundled in),
// served to the host as a ui:// resource. Rebuild after changing widgets/*.
export const WIDGET_HTML: Record<string, string> = ${JSON.stringify(out)};
`;

await mkdir(join(root, "src", "widgets"), { recursive: true });
await writeFile(join(root, "src", "widgets", "generated.ts"), ts);
console.log(`Wrote src/widgets/generated.ts (${WIDGETS.length} widgets).`);
