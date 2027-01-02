// Shared widget runtime. Every widget is a tiny React app that talks to the host
// (Claude or ChatGPT) through the STANDARD @modelcontextprotocol/ext-apps APIs —
// nothing client-specific — so one bundle renders in both.
//
// The host pipes the tool's result into the iframe via `ontoolresult`; the widget
// reads `structuredContent` (the same object the tool returns to the model) and
// renders it. For writes, the widget calls a tool back through the host with
// `app.callServerTool(...)`. Theme comes from the host, applied with ext-apps'
// own hooks so colours and fonts match the surrounding chat in light and dark.
//
// Pure data/state logic lives in ./data.ts (unit tested in Node); this file is
// only the React/DOM glue.
import { StrictMode, useState, type ComponentType, type ReactElement, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
	useApp,
	useHostStyleVariables,
	useDocumentTheme,
	type App,
} from "@modelcontextprotocol/ext-apps/react";
import { money, type ToolResultParams } from "./data.ts";

export { money };
export type { ToolResultParams };

// Connect to the host and track the latest tool result and the host theme.
// Handlers are set in onAppCreated (before connect) so no early result is missed.
// `result` is undefined until the host delivers one — that's the loading state.
export function useWidget(name: string): {
	app: App | null;
	theme: string;
	result: ToolResultParams | undefined;
} {
	const [result, setResult] = useState<ToolResultParams | undefined>(undefined);
	const { app } = useApp({
		appInfo: { name, version: "0.9.0" },
		capabilities: {},
		autoResize: true,
		onAppCreated: (a) => {
			a.ontoolresult = (params) => setResult(params as ToolResultParams);
			a.onerror = (err: unknown) => {
				const message = err instanceof Error ? err.message : String(err);
				setResult({ content: [{ type: "text", text: message }], isError: true });
			};
		},
	});
	useHostStyleVariables(app);
	const theme = useDocumentTheme();
	return { app, theme, result };
}

// A centred status line, used for loading and empty states.
export function Center({ children }: { children: ReactNode }): ReactElement {
	return <div className="status">{children}</div>;
}

// A clear, recoverable error message (never a raw stack).
export function ErrorBox({ children }: { children: ReactNode }): ReactElement {
	return <div className="status error">{children}</div>;
}

// Mount a widget component into the page's #root.
export function mount(Widget: ComponentType): void {
	const el = document.getElementById("root");
	if (!el) throw new Error("widget root element missing");
	createRoot(el).render(
		<StrictMode>
			<Widget />
		</StrictMode>,
	);
}
