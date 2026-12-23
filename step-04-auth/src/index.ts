import { AsyncLocalStorage } from "node:async_hooks";
import { McpServer, ResourceTemplate } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { requireMcpAuth } from "@better-auth/mcp";
import { z } from "zod";
import { type AuthEnv, getMembership, getAuth } from "./auth.ts";

interface Env extends AuthEnv {
	NOTES: KVNamespace;
}

type Note = {
	id: string;
	text: string;
	createdAt: string;
};

type AuthContext = {
	userId: string;
	orgId: string;
	role: string;
};

function generateId(): string {
	return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
}

// KV key helpers — every note is scoped to a company and user.
// org:<orgId>:user:<userId>:note:<noteId>
function notePrefix(orgId: string, userId: string): string {
	return `org:${orgId}:user:${userId}:note:`;
}
function noteKey(orgId: string, userId: string, id: string): string {
	return `${notePrefix(orgId, userId)}${id}`;
}

// Per-request stores accessed by tool and resource callbacks.
const envStorage = new AsyncLocalStorage<Env>();
const authStorage = new AsyncLocalStorage<AuthContext>();

function createServer(): McpServer {
	const env = envStorage.getStore()!;
	const auth = authStorage.getStore()!;

	const server = new McpServer({
		name: "learn-mcp-step-04",
		version: "0.4.0",
	});

	// ---- Resources -------------------------------------------------------
	// Each note is exposed as note://{id}.
	// The list callback returns only this user's notes.
	// The read callback looks up the note using the user-scoped KV key.
	server.registerResource(
		"note",
		new ResourceTemplate("note://{id}", {
			list: async () => {
				const prefix = notePrefix(auth.orgId, auth.userId);
				const result = await env.NOTES.list({ prefix });
				return {
					resources: result.keys.map((k) => {
						const id = k.name.slice(prefix.length);
						return { uri: `note://${id}`, name: id, mimeType: "text/plain" };
					}),
				};
			},
		}),
		{
			title: "Account note",
			description:
				"A single Stockroom account note. Attach it to your conversation to let the model read it without calling a tool.",
			mimeType: "text/plain",
		},
		async (uri, variables) => {
			const id = variables["id"] as string;
			const raw = await env.NOTES.get(noteKey(auth.orgId, auth.userId, id));
			if (!raw) throw new Error(`Note "${id}" not found.`);
			const note = JSON.parse(raw) as Note;
			return {
				contents: [
					{
						uri: uri.href,
						text: `[${note.id}] ${note.createdAt.slice(0, 10)}\n\n${note.text}`,
						mimeType: "text/plain",
					},
				],
			};
		},
	);

	// ---- Prompt ----------------------------------------------------------
	server.registerPrompt(
		"summarize_notes",
		{
			title: "Summarize my notes",
			description:
				"Start a summary of your Stockroom account notes. Pick this from the slash menu to get a quick review of recent call logs and next steps.",
			argsSchema: z.object({
				tag: z
					.string()
					.optional()
					.describe("Optional keyword to focus on (e.g. 'pricing', 'demo', 'Karachi')."),
			}),
		},
		({ tag }) => {
			const focus = tag ? ` Focus on notes that mention "${tag}".` : "";
			return {
				messages: [
					{
						role: "user" as const,
						content: {
							type: "text" as const,
							text:
								`Use the list_notes tool to fetch my recent Stockroom account notes, ` +
								`then write a brief summary (3–5 bullet points) of the key follow-ups and next steps.${focus} ` +
								`Cite each relevant note's ID in brackets.`,
						},
					},
				],
			};
		},
	);

	// ---- Tools -----------------------------------------------------------

	server.registerTool(
		"list_notes",
		{
			description:
				"List account notes for Stockroom sales reps. Use this when the user wants to see, browse or review their notes. Returns a page of notes with a cursor for the next page.",
			inputSchema: z.object({
				limit: z.number().int().min(1).max(50).default(20).describe("Number of notes to return (1–50)."),
				cursor: z.string().optional().describe("Pagination cursor from a previous list_notes call."),
				sort: z.enum(["newest", "oldest"]).default("newest").describe("Sort order: 'newest' (default)."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ limit, cursor, sort }) => {
			const prefix = notePrefix(auth.orgId, auth.userId);
			const result = await env.NOTES.list({ prefix });
			let keys = result.keys.map((k) => k.name);
			if (sort === "newest") keys = keys.reverse();

			const offset = cursor ? parseInt(cursor, 10) : 0;
			const page = keys.slice(offset, offset + limit);
			const nextCursor = offset + limit < keys.length ? String(offset + limit) : undefined;

			const notes: Note[] = [];
			for (const key of page) {
				const raw = await env.NOTES.get(key);
				if (raw) notes.push(JSON.parse(raw) as Note);
			}

			const text =
				notes.length === 0
					? "No notes found."
					: `${notes.length} note${notes.length === 1 ? "" : "s"}:\n\n` +
						notes.map((n) => `[${n.id}] ${n.createdAt.slice(0, 10)} — ${n.text}`).join("\n");

			return {
				content: [{ type: "text" as const, text }],
				structuredContent: { notes, nextCursor, total_returned: notes.length },
			};
		},
	);

	server.registerTool(
		"get_note",
		{
			description:
				"Get the full text of a single account note by its ID. Use this when the user asks about a specific note.",
			inputSchema: z.object({
				id: z.string().min(1).describe("The note ID returned by list_notes or create_note."),
			}),
			annotations: { readOnlyHint: true, openWorldHint: false },
		},
		async ({ id }) => {
			const raw = await env.NOTES.get(noteKey(auth.orgId, auth.userId, id));
			if (!raw) {
				return {
					content: [{ type: "text" as const, text: `No note found with ID "${id}". Use list_notes to see the available note IDs.` }],
					isError: true,
				};
			}
			const note = JSON.parse(raw) as Note;
			return {
				content: [{ type: "text" as const, text: `Note ${note.id} (${note.createdAt.slice(0, 10)}): ${note.text}` }],
				structuredContent: { note },
			};
		},
	);

	server.registerTool(
		"create_note",
		{
			description:
				"Create a new account note for a Stockroom sales rep. Use this when the user wants to record or save something. The note is stored permanently in Workers KV.",
			inputSchema: z.object({
				text: z.string().min(1).max(500).describe("The note text to save (1–500 characters)."),
			}),
			annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
		},
		async ({ text }) => {
			const id = generateId();
			const note: Note = { id, text, createdAt: new Date().toISOString() };
			await env.NOTES.put(noteKey(auth.orgId, auth.userId, id), JSON.stringify(note));
			handler.notify.resourcesChanged();
			return {
				content: [{ type: "text" as const, text: `Note saved (ID: ${id}): ${text}` }],
				structuredContent: { note },
			};
		},
	);

	server.registerTool(
		"delete_note",
		{
			description:
				"Permanently delete an account note by its ID. Use this only when the user explicitly asks to delete a note. This action cannot be undone.",
			inputSchema: z.object({
				id: z.string().min(1).describe("The note ID to delete, as returned by list_notes or create_note."),
			}),
			annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
		},
		async ({ id }) => {
			const raw = await env.NOTES.get(noteKey(auth.orgId, auth.userId, id));
			if (!raw) {
				return {
					content: [{ type: "text" as const, text: `No note found with ID "${id}". Use list_notes to see the available note IDs.` }],
					isError: true,
				};
			}
			await env.NOTES.delete(noteKey(auth.orgId, auth.userId, id));
			handler.notify.resourcesChanged();
			return {
				content: [{ type: "text" as const, text: `Note "${id}" deleted.` }],
				structuredContent: { deleted: true, id },
			};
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
			if (auth.role !== "admin") {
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
			return envStorage.run(env, () => auth.handler(request));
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

				// Look up org and role from D1 on every request so revocations and
				// role changes take effect immediately (not frozen at token issue time).
				const membership = await getMembership(env.DB, userId);
				if (!membership) {
					return new Response(
						JSON.stringify({ jsonrpc: "2.0", error: { code: -32603, message: "No organization found for this user." }, id: null }),
						{ status: 403, headers: { "Content-Type": "application/json" } },
					);
				}

				const authCtx: AuthContext = {
					userId,
					orgId: membership.organizationId,
					role: membership.role,
				};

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
} satisfies ExportedHandler<Env>;
