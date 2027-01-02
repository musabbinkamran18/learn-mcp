// The queue consumer (step 12): drains import messages in the background.
//
// The same Worker that serves /mcp also runs this `queue()` logic — one code
// base, the same tenant helpers (book: one person looks after the server). The
// producer (bulk_import_orders) puts messages on the queue and answers at once;
// here we write each row to Neon, idempotently, re-checking who the work is for.
//
// Three rules this file exists to enforce (AGENTS.md, Multi-tenancy):
//   * Every message carries the tenant envelope; the consumer reads the company
//     and user from it, never from a row's contents.
//   * Delivery is AT-LEAST-ONCE, so every write is idempotent: the
//     (org_id, import_id, row_number) key means a redelivered message creates
//     nothing twice.
//   * Authority is re-checked at run time: right before writing, we confirm the
//     user who started the import is still a member of that company. If not, the
//     import is refused — the role captured when the work began is not trusted
//     (book lesson 18.12).

import type { DbEnv } from "./db.ts";
import { forTenantCtx } from "./db.ts";
import { lookupTenancy, type TenantContext, type TenantEnvelope } from "./tenant.ts";
import { getMembershipInOrg } from "./auth.ts";
import { IMPORT_WRITES, IMPORT_READS, ORDER_WRITES } from "./sales.ts";
import type { ImportMessage, ImportRow } from "./imports.ts";

// The little slice of a database client the import code uses. Both node-postgres
// (in the Worker, via forTenantCtx) and PGlite (in the tests) satisfy it, so the
// exact same write logic is exercised by the tests.
export interface SqlClient {
	query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}

// Build a tenant context from a message envelope, so the import writes go through
// the same tenant router as the tools (the right database for the company, with
// the company set for the transaction). The role is only used by isAdmin, which
// the import path never calls, so a placeholder is fine on the refused path.
async function tenantCtxForEnvelope(
	env: DbEnv,
	orgId: string,
	userId: string,
	role: string,
): Promise<TenantContext> {
	const { tier, hyperdriveBinding } = await lookupTenancy(env, orgId);
	return { orgId, userId, role, tier, hyperdriveBinding };
}

// Write one source row as a single-line order, idempotently. Returns the new
// order id, null if the order already existed (a redelivery), or a failure
// reason for a DATA problem the user must fix. An unexpected error (e.g. the
// database dropped) is thrown, so the caller can retry the whole message.
async function writeOneRow(
	client: SqlClient,
	orgId: string,
	importId: string,
	row: ImportRow,
	today: string,
): Promise<{ ok: true; orderId: number | null } | { ok: false; reason: string }> {
	const cust = await client.query(ORDER_WRITES.findCustomer, [orgId, row.customerId]);
	if (cust.rows.length === 0) return { ok: false, reason: `Customer ${row.customerId} not found.` };

	const prods = await client.query(ORDER_WRITES.findProducts, [orgId, [row.productId]]);
	if (prods.rows.length === 0) return { ok: false, reason: `Product ${row.productId} not found.` };
	const price = prods.rows[0].list_price as string;

	const next = await client.query(IMPORT_WRITES.nextOrderId, [orgId]);
	const orderId = Number(next.rows[0].next);
	const ins = await client.query(IMPORT_WRITES.insertImportedOrder, [
		orgId,
		orderId,
		row.customerId,
		row.orderDate ?? today,
		importId,
		row.rowNumber,
	]);
	// No row back means the (import_id, import_row) already exists: a redelivery.
	// The order and its line were written on the first delivery — do nothing.
	if (ins.rows.length === 0) return { ok: true, orderId: null };

	const newId = Number(ins.rows[0].order_id);
	await client.query(ORDER_WRITES.insertItem, [orgId, newId, row.productId, row.quantity, price]);
	return { ok: true, orderId: newId };
}

// Write a batch of rows. Each row runs inside a SAVEPOINT so one bad row's work
// is undone without poisoning the rest of the transaction — the exact bug of
// "one failure sends the whole batch back". A data failure is recorded (after the
// savepoint rollback, so it persists) and the loop goes on; an unexpected error
// is rethrown to retry the whole message.
export async function writeImportRows(
	client: SqlClient,
	orgId: string,
	importId: string,
	rows: ImportRow[],
): Promise<{ done: number; failed: number }> {
	const today = new Date().toISOString().slice(0, 10);
	let done = 0;
	let failed = 0;

	for (const row of rows) {
		await client.query("SAVEPOINT import_row");
		let result: Awaited<ReturnType<typeof writeOneRow>>;
		try {
			result = await writeOneRow(client, orgId, importId, row, today);
		} catch (err) {
			await client.query("ROLLBACK TO SAVEPOINT import_row").catch(() => {});
			throw err; // infrastructure: retry the whole message
		}

		if (result.ok) {
			await client.query("RELEASE SAVEPOINT import_row");
			await client.query(IMPORT_WRITES.recordRowDone, [orgId, importId, row.rowNumber, result.orderId]);
			done++;
		} else {
			// Undo any partial work for this row, then record the failure.
			await client.query("ROLLBACK TO SAVEPOINT import_row");
			await client.query("RELEASE SAVEPOINT import_row");
			await client.query(IMPORT_WRITES.recordRowFailed, [orgId, importId, row.rowNumber, result.reason]);
			failed++;
		}
	}
	return { done, failed };
}

// Refuse an import (or the rest of it): mark the import 'refused' and record its
// remaining rows failed with a reason, writing NO orders. Used when the consumer
// finds the user who started the import is no longer a member of the company.
export async function writeRefusal(
	client: SqlClient,
	orgId: string,
	importId: string,
	rows: ImportRow[],
	reason: string,
): Promise<void> {
	await client.query(IMPORT_WRITES.markRefused, [orgId, importId, reason]);
	for (const row of rows) {
		await client.query(IMPORT_WRITES.recordRowFailed, [
			orgId,
			importId,
			row.rowNumber,
			`Import refused: ${reason}`,
		]);
	}
}

// Decide, from the message envelope, whether this import may still be written.
// Authority is re-checked here — right before the write — because the import can
// run long after the request that started it (book lesson 18.12). Reads only D1,
// so it is unit-testable with a stub database and no Postgres.
export async function checkImportAuthority(
	env: Pick<DbEnv, "DB">,
	envelope: TenantEnvelope,
): Promise<{ allowed: true; role: string } | { allowed: false; reason: string }> {
	const membership = await getMembershipInOrg(env.DB, envelope.userId, envelope.orgId);
	if (!membership) {
		return {
			allowed: false,
			reason: "The user who started this import is no longer a member of the company.",
		};
	}
	return { allowed: true, role: membership.role };
}

// Mark the import completed once every row (done or failed) is accounted for.
// Idempotent and guarded on status = 'running', so it never overwrites 'refused'.
export async function maybeComplete(client: SqlClient, orgId: string, importId: string): Promise<void> {
	const h = await client.query(IMPORT_READS.totalRows, [orgId, importId]);
	if (h.rows.length === 0 || h.rows[0].status !== "running") return;
	const total = Number(h.rows[0].total_rows);
	const c = await client.query(IMPORT_READS.counts, [orgId, importId]);
	const seen = c.rows.reduce((sum, r) => sum + Number(r.n), 0);
	if (seen >= total) await client.query(IMPORT_WRITES.markCompleted, [orgId, importId]);
}

// Handle one import message: re-check authority, then write its rows.
async function handleImportMessage(env: DbEnv, body: ImportMessage): Promise<void> {
	const { envelope, importId, rows } = body;

	// Authority at run time: is the user still a member of the company the import
	// was started for? The message proves the import's origin, not the user's
	// CURRENT right to write.
	const authority = await checkImportAuthority(env, envelope);
	const role = authority.allowed ? authority.role : "member"; // placeholder only routes

	const ctx = await tenantCtxForEnvelope(env, envelope.orgId, envelope.userId, role);
	await forTenantCtx(env, ctx, async (client) => {
		if (!authority.allowed) {
			// The user was removed (or moved) since the import began. Write no order,
			// mark the import refused, and record these rows failed with a reason.
			await writeRefusal(client as SqlClient, envelope.orgId, importId, rows, authority.reason);
		} else {
			await writeImportRows(client as SqlClient, envelope.orgId, importId, rows);
		}
		await maybeComplete(client as SqlClient, envelope.orgId, importId);
	});
}

// Handle one dead-letter message: its rows ran out of retries, so mark them
// failed with a reason and let the import finish instead of waiting forever.
async function handleDlqMessage(env: DbEnv, body: ImportMessage): Promise<void> {
	const { envelope, importId, rows } = body;
	const ctx = await tenantCtxForEnvelope(env, envelope.orgId, envelope.userId, "member");
	await forTenantCtx(env, ctx, async (client) => {
		for (const row of rows) {
			await client.query(IMPORT_WRITES.recordRowFailed, [
				envelope.orgId,
				importId,
				row.rowNumber,
				"Could not be imported after repeated retries (moved to the dead-letter queue).",
			]);
		}
		await maybeComplete(client as SqlClient, envelope.orgId, importId);
	});
}

// The Worker's queue() handler, for BOTH the import queue and its dead-letter
// queue (the batch's queue name tells them apart). Each message is acked on
// success or retried on an unexpected error; because every write is idempotent, a
// retry is always safe. A message that keeps failing is moved to the dead-letter
// queue by Cloudflare after the configured retries.
export async function handleQueue(batch: MessageBatch<ImportMessage>, env: DbEnv): Promise<void> {
	const isDlq = batch.queue.endsWith("-dlq");
	for (const msg of batch.messages) {
		try {
			if (isDlq) await handleDlqMessage(env, msg.body);
			else await handleImportMessage(env, msg.body);
			msg.ack();
		} catch (err) {
			console.error(
				`import message on ${batch.queue} failed, will retry:`,
				err instanceof Error ? err.message : String(err),
			);
			msg.retry();
		}
	}
}
