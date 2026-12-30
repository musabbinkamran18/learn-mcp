-- 0004_roles_and_rls.sql
--
-- PRODUCTION SAFETY: a least-privilege role for the Worker, and row-level
-- security so Postgres itself keeps each company's rows apart (book lessons
-- 19.8, 19.9, 19.10). This is the second guard behind every tool's WHERE org_id.
--
-- Two roles:
--   * the OWNER role (whoever runs these migrations) owns the tables and can
--     change the schema. Only the migration and seed scripts use it.
--   * app_connector — what the Worker connects as, through Hyperdrive. It can
--     read and write business rows but CANNOT change the schema, and it has
--     NOBYPASSRLS so it can never skip a policy.
--
-- Why create the role here and not in the Neon console: a role made in the
-- console or API joins neon_superuser and inherits BYPASSRLS, which would skip
-- every policy below. Created here it is NOBYPASSRLS. A test reads rolbypassrls
-- and fails if it is ever true.

-- ---- The least-privilege connector role ------------------------------------
-- Created with LOGIN so the Worker can connect, but WITHOUT a password here
-- (a password in a committed file would be a leak). Set the password by hand
-- after migrating — see NOTES.md. Idempotent: skip if it already exists.
DO $$
BEGIN
	IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_connector') THEN
		CREATE ROLE app_connector LOGIN NOBYPASSRLS NOCREATEDB NOCREATEROLE NOSUPERUSER;
	END IF;
END
$$;

-- The connector may use the schema and read/write the five business tables,
-- nothing more. No CREATE, no DDL, no _migrations ledger, no TRUNCATE.
GRANT USAGE ON SCHEMA public TO app_connector;
GRANT SELECT, INSERT, UPDATE, DELETE ON
	categories, products, customers, orders, order_items
TO app_connector;

-- compare_designs reads the bundled demo spreadsheet, which is reference data
-- (no org_id, no tenant rows), so the connector may read it but not write it.
GRANT USAGE ON SCHEMA staging TO app_connector;
GRANT SELECT ON staging.flat_sales TO app_connector;

-- Belt and braces: make sure TRUNCATE was never granted (row-level security
-- does not apply to TRUNCATE, so a TRUNCATE right would bypass the guard).
REVOKE TRUNCATE ON categories, products, customers, orders, order_items FROM app_connector;

-- ---- Row-level security on every business table ----------------------------
-- ENABLE turns policies on for ordinary roles; FORCE makes them apply to the
-- table's OWNER too, so even the migration/seed scripts must set the company
-- (they do). The policy is FOR ALL roles (not only the connector), USING for
-- reads/updates/deletes and WITH CHECK for inserts/updates, both comparing
-- org_id with the company set for the current transaction. current_setting with
-- the second argument true returns NULL when nothing is set, so a query with no
-- company fails closed: it sees no rows and may write none.

ALTER TABLE categories  ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories  FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON categories  FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE products    ENABLE ROW LEVEL SECURITY;
ALTER TABLE products    FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON products    FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE customers   ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers   FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON customers   FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE orders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders      FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON orders      FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON order_items FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));
