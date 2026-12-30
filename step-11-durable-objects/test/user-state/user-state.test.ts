import { runInDurableObject, runDurableObjectAlarm } from "cloudflare:test";
import { exports as workerExports } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { RATE_LIMIT_MAX, DRAFT_TTL_MS, type Draft } from "../../src/user-state.ts";

// The UserState Durable Object, tested in the real Worker runtime (miniflare), so
// the rate-limit test exercises the ACTUAL input-gate guarantee, not a fake. The
// namespace is this Worker's own export, reached exactly as the tools reach it.
const ns = workerExports.UserState;
const freshStub = (prefix: string) => ns.getByName(`${prefix}:${crypto.randomUUID()}`);

describe("UserState draft order", () => {
	it("builds a draft over several calls, summing quantities per product", async () => {
		const s = freshStub("org:draft:user");
		await s.addToDraft({ customerId: 5, items: [{ productId: 1, quantity: 2 }] });
		await s.addToDraft({
			items: [
				{ productId: 1, quantity: 3 },
				{ productId: 2, quantity: 1 },
			],
		});
		const draft = await s.viewDraft();
		expect(draft?.customerId).toBe(5);
		const byId = Object.fromEntries((draft?.lines ?? []).map((l) => [l.productId, l.quantity]));
		expect(byId[1]).toBe(5); // 2 + 3, merged
		expect(byId[2]).toBe(1);
	});

	it("clears the draft", async () => {
		const s = freshStub("org:draft:user");
		await s.addToDraft({ customerId: 1, items: [{ productId: 1, quantity: 1 }] });
		await s.clearDraft();
		expect(await s.viewDraft()).toBeNull();
	});
});

describe("UserState naming isolation", () => {
	it("two users with the same user id in different companies never share a draft", async () => {
		// The name carries the company, so these are two different objects.
		const userId = `u-${crypto.randomUUID()}`;
		const a = ns.getByName(`org:A:user:${userId}`);
		const b = ns.getByName(`org:B:user:${userId}`);
		await a.addToDraft({ customerId: 10, items: [{ productId: 1, quantity: 1 }] });
		expect((await a.viewDraft())?.customerId).toBe(10);
		expect(await b.viewDraft()).toBeNull();
	});
});

describe("UserState rate limit", () => {
	it("allows exactly RATE_LIMIT_MAX simultaneous calls and refuses the next", async () => {
		const s = freshStub("org:rl:user");
		// Fire them all at once. The object is single-threaded and its input gate
		// serializes the read-modify-writes, so the count can't be slipped past.
		const results = await Promise.all(
			Array.from({ length: RATE_LIMIT_MAX + 1 }, () => s.checkRateLimit()),
		);
		const allowed = results.filter((r) => r.ok);
		const refused = results.filter((r) => !r.ok);
		expect(allowed).toHaveLength(RATE_LIMIT_MAX);
		expect(refused).toHaveLength(1);
		const one = refused[0];
		if (one && !one.ok) expect(one.retryAfterSeconds).toBeGreaterThan(0);
	});
});

describe("UserState clean-up alarm", () => {
	it("clears a draft left untouched past the TTL", async () => {
		const s = freshStub("org:alarm:user");
		// Plant a stale draft directly in storage and schedule the alarm now.
		await runInDurableObject(s, async (_instance, state) => {
			const stale: Draft = {
				customerId: 1,
				orderDate: null,
				lines: [{ productId: 1, quantity: 1 }],
				updatedAt: Date.now() - DRAFT_TTL_MS - 1000,
			};
			await state.storage.put("draft", stale);
			await state.storage.setAlarm(Date.now());
		});
		await runDurableObjectAlarm(s);
		expect(await s.viewDraft()).toBeNull();
	});

	it("keeps a draft that was touched recently (reschedules instead of clearing)", async () => {
		const s = freshStub("org:alarm:user");
		await s.addToDraft({ customerId: 1, items: [{ productId: 1, quantity: 1 }] });
		// Force the alarm to fire now; the draft is fresh, so it must survive.
		await runInDurableObject(s, async (_instance, state) => {
			await state.storage.setAlarm(Date.now());
		});
		await runDurableObjectAlarm(s);
		expect(await s.viewDraft()).not.toBeNull();
	});
});
