// Per-user state with a Durable Object (step 11).
//
// The /mcp handler is stateless (book lesson 17.4): the Worker keeps nothing in
// memory between requests, because any request may hit a different copy. But two
// kinds of state must be exact and must survive between tool calls:
//
//   * a DRAFT ORDER a user builds over several messages (add a product, review,
//     submit), and
//   * a RATE-LIMIT counter, so a runaway script can't slip past the limit with
//     two calls at once.
//
// Workers KV is too slow to agree with itself for this, and Neon is the wrong home
// for short-lived drafts and counters. A Durable Object is one named instance with
// its own storage; every request for that name reaches the SAME object, so its
// reads and writes are strongly consistent. We give each signed-in user their own
// UserState object (named org:<orgId>:user:<userId>, built from the verified token
// — never from tool input), and the MCP tools call it.
//
// This is NOT the old McpAgent pattern of one Durable Object per MCP session. The
// object here is keyed by the authenticated USER, so a user's draft is the same
// across chats and reconnects, and the handler stays stateless.

import { DurableObject } from "cloudflare:workers";

// ---- Tunables --------------------------------------------------------------

// At most RATE_LIMIT_MAX write-tool calls per user per RATE_LIMIT_WINDOW_MS.
export const RATE_LIMIT_MAX = 20;
export const RATE_LIMIT_WINDOW_MS = 60_000; // one minute

// Clear a draft that has gone untouched for this long (an alarm does it).
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Storage keys inside the object. The object is already per-user, so these are
// plain keys — the user id is the object's name, not part of the key.
const DRAFT_KEY = "draft";
const RATE_LIMIT_KEY = "rateLimit";

// ---- Shapes ----------------------------------------------------------------

export type DraftLine = { productId: number; quantity: number };

// A draft order being built up over several tool calls. customerId and orderDate
// may be null until the user sets them; submit_draft requires a customer.
export type Draft = {
	customerId: number | null;
	orderDate: string | null; // YYYY-MM-DD, or null to mean "today" at submit time
	lines: DraftLine[];
	updatedAt: number; // epoch ms of the last change, used by the clean-up alarm
};

export type AddToDraftInput = {
	customerId?: number;
	orderDate?: string;
	items?: DraftLine[];
};

// The result of a rate-limit check. On rejection we tell the caller how long to
// wait, so the model can act on it (book lesson 17.3) instead of guessing.
export type RateLimitResult =
	| { ok: true; remaining: number }
	| { ok: false; retryAfterSeconds: number };

type RateLimitState = { windowStart: number; count: number };

function emptyDraft(now: number): Draft {
	return { customerId: null, orderDate: null, lines: [], updatedAt: now };
}

// ---- The Durable Object ----------------------------------------------------

export class UserState extends DurableObject {
	// Add to (or start) this user's draft order: optionally set the customer and
	// date, and add product lines. Quantities for a product already in the draft
	// are summed. Returns the updated draft. Each change bumps updatedAt and (re)sets
	// the clean-up alarm, so a draft that stops being touched is cleared after a day.
	async addToDraft(input: AddToDraftInput): Promise<Draft> {
		const now = Date.now();
		const draft = (await this.ctx.storage.get<Draft>(DRAFT_KEY)) ?? emptyDraft(now);

		if (input.customerId !== undefined) draft.customerId = input.customerId;
		if (input.orderDate !== undefined) draft.orderDate = input.orderDate;

		if (input.items && input.items.length > 0) {
			const merged = new Map<number, number>(draft.lines.map((l) => [l.productId, l.quantity]));
			for (const it of input.items) {
				merged.set(it.productId, (merged.get(it.productId) ?? 0) + it.quantity);
			}
			draft.lines = [...merged].map(([productId, quantity]) => ({ productId, quantity }));
		}

		draft.updatedAt = now;
		await this.ctx.storage.put(DRAFT_KEY, draft);
		// Clear the draft 24h after THIS change if nothing touches it again.
		await this.ctx.storage.setAlarm(now + DRAFT_TTL_MS);
		return draft;
	}

	// The current draft, or null if there is none.
	async viewDraft(): Promise<Draft | null> {
		return (await this.ctx.storage.get<Draft>(DRAFT_KEY)) ?? null;
	}

	// Throw the draft away (the user starts over, or the order was submitted).
	async clearDraft(): Promise<void> {
		await this.ctx.storage.delete(DRAFT_KEY);
	}

	// Count one write-tool call against this user's per-minute limit, atomically.
	//
	// A Durable Object runs single-threaded, and its input gate holds back other
	// events while this handler awaits storage, so the read-modify-write below can't
	// interleave with a second call — two "parallel" calls are counted one after the
	// other, and the 21st in a window is refused. That exactness is why a counter
	// belongs here and not in KV, where two calls could read the same stale count
	// (book lesson 18.11). It is a fixed window: the first call starts the window and
	// the window resets once RATE_LIMIT_WINDOW_MS has passed.
	async checkRateLimit(): Promise<RateLimitResult> {
		const now = Date.now();
		const state = await this.ctx.storage.get<RateLimitState>(RATE_LIMIT_KEY);

		if (!state || now - state.windowStart >= RATE_LIMIT_WINDOW_MS) {
			await this.ctx.storage.put(RATE_LIMIT_KEY, { windowStart: now, count: 1 });
			return { ok: true, remaining: RATE_LIMIT_MAX - 1 };
		}

		if (state.count >= RATE_LIMIT_MAX) {
			const msLeft = state.windowStart + RATE_LIMIT_WINDOW_MS - now;
			return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(msLeft / 1000)) };
		}

		state.count += 1;
		await this.ctx.storage.put(RATE_LIMIT_KEY, state);
		return { ok: true, remaining: RATE_LIMIT_MAX - state.count };
	}

	// The clean-up alarm. Durable Objects have no "is anyone still there?" event, so
	// a draft left behind would live forever. On each change we set an alarm for
	// updatedAt + 24h; when it fires we clear the draft only if it has really gone
	// untouched that long, and otherwise reschedule for the time left. When no
	// requests arrive the object simply goes idle (it costs nothing and keeps its
	// storage); the alarm still fires on schedule to do the clean-up.
	async alarm(): Promise<void> {
		const draft = await this.ctx.storage.get<Draft>(DRAFT_KEY);
		if (!draft) return;
		const idleFor = Date.now() - draft.updatedAt;
		if (idleFor >= DRAFT_TTL_MS) {
			await this.ctx.storage.delete(DRAFT_KEY);
		} else {
			await this.ctx.storage.setAlarm(draft.updatedAt + DRAFT_TTL_MS);
		}
	}
}
