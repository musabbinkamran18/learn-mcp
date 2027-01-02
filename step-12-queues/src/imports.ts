// Bulk order import (step 12): the message shape and the CSV parsing.
//
// A client arrives with years of orders in a spreadsheet. A tool that tried to
// insert them all in one call would time out and leave a half-finished import
// (Workers have a wall-clock limit per request). Instead `bulk_import_orders`
// parses the CSV, splits it into small messages, and puts them on a Cloudflare
// Queue; the Worker's `queue()` handler drains them in the background, writing to
// Neon at a pace the database can handle, with retries and a dead-letter queue.
//
// This module is deliberately dependency-light (types + pure functions) so it can
// be unit-tested on its own and imported by both the producer tool and the
// consumer without pulling in the database driver.

import type { TenantEnvelope } from "./tenant.ts";

// ---- Limits ----------------------------------------------------------------
// The CSV travels as text INSIDE the tool call, so it passes through the model's
// context window — it must stay small. (See NOTES.md for how this changes once
// clients support the File Uploads extension and the bytes skip the model.)
export const MAX_CSV_BYTES = 128 * 1024; // 128 KB of CSV text
export const MAX_ROWS = 2000; // data rows (header excluded)

// One queue message carries a chunk of rows. Smaller chunks mean more messages
// but smaller retries; 50 keeps each message well under the 128 KB message limit.
export const ROWS_PER_MESSAGE = 50;

// Queue.sendBatch accepts at most 100 messages (and 256 KB) per call.
export const SEND_BATCH_SIZE = 100;

// The exact header the CSV must have, in this order. Treating the header as a
// contract (checked where the message comes in) is the cheapest way to reject a
// wrong file before any row is queued.
export const IMPORT_COLUMNS = ["customer_id", "product_id", "quantity", "order_date"] as const;

// ---- Shapes ----------------------------------------------------------------

// One well-formed source row: a single-line order to create. rowNumber is the
// 1-based line in the data (the header is not counted), and it is half of the
// idempotency key (org_id, import_id, row_number) — a retried message carries the
// same row_number, so the row is never imported twice.
export type ImportRow = {
	rowNumber: number;
	customerId: number;
	productId: number;
	quantity: number;
	orderDate: string | null; // YYYY-MM-DD, or null to mean "today" at write time
};

// What the producer puts on the queue: the tenant envelope (so the consumer can
// re-check who the work is for), the import id, and a chunk of rows.
export type ImportMessage = {
	envelope: TenantEnvelope;
	importId: string;
	rows: ImportRow[];
};

// A row that could not even be parsed (wrong column count, non-numeric id). These
// are recorded as failed right away, so the import's totals add up without ever
// queueing a row that can't succeed.
export type RowFailure = { rowNumber: number; reason: string };

export type ParseResult = {
	// A whole-file problem (bad header, too large, too many rows). When set, nothing
	// should be queued and the tool returns this message.
	error?: string;
	rows: ImportRow[]; // well-formed rows, ready to queue
	failures: RowFailure[]; // malformed rows, to record as failed immediately
	totalDataRows: number; // rows + failures: the import's denominator
};

// ---- CSV parsing -----------------------------------------------------------
// A small, strict parser for the fixed header above. It does NOT handle quoted
// fields with embedded commas — the import columns are ids, a quantity and a
// date, none of which contain commas — which keeps the rule a learner can read.

export function parseOrdersCsv(csv: string): ParseResult {
	const bytes = new TextEncoder().encode(csv).length;
	if (bytes > MAX_CSV_BYTES) {
		return {
			error: `The CSV is ${Math.ceil(bytes / 1024)} KB, over the ${MAX_CSV_BYTES / 1024} KB limit. Split it into smaller files or use a file upload once your client supports it.`,
			rows: [],
			failures: [],
			totalDataRows: 0,
		};
	}

	const lines = csv.split(/\r?\n/).filter((l) => l.trim().length > 0);
	if (lines.length === 0) {
		return { error: "The CSV is empty.", rows: [], failures: [], totalDataRows: 0 };
	}

	const header = lines[0].split(",").map((h) => h.trim().toLowerCase());
	const expected = IMPORT_COLUMNS.join(",");
	if (header.join(",") !== expected) {
		return {
			error: `The header must be exactly "${expected}". Got "${header.join(",")}".`,
			rows: [],
			failures: [],
			totalDataRows: 0,
		};
	}

	const dataLines = lines.slice(1);
	if (dataLines.length > MAX_ROWS) {
		return {
			error: `The file has ${dataLines.length} rows, over the ${MAX_ROWS}-row limit per import.`,
			rows: [],
			failures: [],
			totalDataRows: 0,
		};
	}

	const rows: ImportRow[] = [];
	const failures: RowFailure[] = [];
	dataLines.forEach((line, i) => {
		const rowNumber = i + 1; // 1-based, header excluded
		const cells = line.split(",").map((c) => c.trim());
		const bad = (reason: string) => failures.push({ rowNumber, reason });

		if (cells.length !== IMPORT_COLUMNS.length) {
			bad(`Expected ${IMPORT_COLUMNS.length} columns, got ${cells.length}.`);
			return;
		}
		const [customerRaw, productRaw, quantityRaw, dateRaw] = cells;
		const customerId = Number(customerRaw);
		const productId = Number(productRaw);
		const quantity = Number(quantityRaw);

		if (!Number.isInteger(customerId) || customerId <= 0) return bad(`Invalid customer_id "${customerRaw}".`);
		if (!Number.isInteger(productId) || productId <= 0) return bad(`Invalid product_id "${productRaw}".`);
		if (!Number.isInteger(quantity) || quantity <= 0 || quantity > 100000)
			return bad(`Invalid quantity "${quantityRaw}".`);
		const orderDate = dateRaw === "" ? null : dateRaw;
		if (orderDate !== null && !/^\d{4}-\d{2}-\d{2}$/.test(orderDate))
			return bad(`Invalid order_date "${dateRaw}" (use YYYY-MM-DD or leave blank).`);

		rows.push({ rowNumber, customerId, productId, quantity, orderDate });
	});

	return { rows, failures, totalDataRows: dataLines.length };
}

// Split an array into chunks of at most `size`.
export function chunk<T>(arr: T[], size: number): T[][] {
	const out: T[][] = [];
	for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
	return out;
}
