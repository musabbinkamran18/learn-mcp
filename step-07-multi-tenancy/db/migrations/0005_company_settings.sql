-- 0005_company_settings.sql
--
-- Per-company settings (step 7): currency, fiscal year start, and the sales
-- threshold the dashboard highlights. One row per company, carrying org_id like
-- every business table, under the SAME forced row-level security so a company can
-- only ever read or write its own settings. Neon is the source of truth; the
-- server also caches a company's settings in Workers KV under org:<orgId>:settings
-- and clears that key on update.

CREATE TABLE IF NOT EXISTS company_settings (
	org_id             text PRIMARY KEY,
	currency           text NOT NULL DEFAULT 'USD',
	-- Month the fiscal year starts, 1-12 (1 = January).
	fiscal_year_start  integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start BETWEEN 1 AND 12),
	-- Orders at or above this value are flagged as large; 0 means no threshold.
	sales_threshold    numeric(12, 2) NOT NULL DEFAULT 0 CHECK (sales_threshold >= 0),
	updated_at         timestamptz NOT NULL DEFAULT now()
);

-- The connector may read and write settings, nothing more (no DDL, no TRUNCATE).
GRANT SELECT, INSERT, UPDATE, DELETE ON company_settings TO app_connector;
REVOKE TRUNCATE ON company_settings FROM app_connector;

-- Forced row-level security, identical to the other business tables (migration
-- 0004): the policy applies to the table owner too, and a query with no company
-- set fails closed.
ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));
