-- 0009_order_imports.sql
--
-- Background bulk imports (step 12). A client arrives with years of orders in a
-- CSV. The bulk_import_orders tool records the import here and puts the rows on a
-- Cloudflare Queue; the Worker's queue consumer drains them into `orders` in the
-- background. Two new tables track the job, and `orders` gains a key back to the
-- source row so an at-least-once redelivery can never create a duplicate order.
--
-- Both new tables carry org_id and run under the SAME forced row-level security
-- as every other business table (migration 0004), so one company's import can
-- never read or write another's.

-- One row per import. status is 'running' until the job finishes; 'refused' if
-- the user who started it lost the right to import before the rows were written
-- (the consumer re-checks membership — book lesson 18.12). done/failed counts are
-- derived from import_rows, so there is no counter to race.
CREATE TABLE IF NOT EXISTS imports (
	org_id      text    NOT NULL,
	import_id   text    NOT NULL,
	-- The user who started the import, from the verified token. get_import_status
	-- shows a user only their own imports.
	started_by  text    NOT NULL,
	filename    text,
	total_rows  integer NOT NULL DEFAULT 0 CHECK (total_rows >= 0),
	status      text    NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'completed', 'refused')),
	reason      text,
	created_at  timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, import_id)
);

-- One row per source CSV row, with its outcome. The (org_id, import_id,
-- row_number) primary key is the idempotency anchor: a redelivered message
-- carries the same row_number, so its INSERT ... ON CONFLICT DO NOTHING is a
-- no-op and the row is recorded (and the order created) exactly once.
CREATE TABLE IF NOT EXISTS import_rows (
	org_id      text    NOT NULL,
	import_id   text    NOT NULL,
	row_number  integer NOT NULL,
	status      text    NOT NULL CHECK (status IN ('done', 'failed')),
	-- Why it failed, for 'failed' rows — what get_import_status reports back so a
	-- person can fix the source and re-import just the corrected rows.
	reason      text,
	order_id    integer,
	created_at  timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, import_id, row_number)
);

-- Tie each imported order back to its source row, and make the order insert
-- idempotent: a partial unique index on (org_id, import_id, import_row) lets the
-- consumer INSERT ... ON CONFLICT DO NOTHING, so a retried message that already
-- wrote its order simply does nothing. Orders created by hand (create_order,
-- submit_draft) leave these NULL and are unaffected by the partial index.
ALTER TABLE orders ADD COLUMN IF NOT EXISTS import_id  text;
ALTER TABLE orders ADD COLUMN IF NOT EXISTS import_row integer;
CREATE UNIQUE INDEX IF NOT EXISTS orders_import_row_uniq
	ON orders (org_id, import_id, import_row)
	WHERE import_id IS NOT NULL;

-- The connector may read and write the two tracking tables, nothing more (no DDL,
-- no TRUNCATE), exactly like the other business tables.
GRANT SELECT, INSERT, UPDATE, DELETE ON imports, import_rows TO app_connector;
REVOKE TRUNCATE ON imports, import_rows FROM app_connector;

-- Forced row-level security, identical to migration 0004: the policy applies to
-- the owner too, and a query with no company set fails closed.
ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rows FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));
