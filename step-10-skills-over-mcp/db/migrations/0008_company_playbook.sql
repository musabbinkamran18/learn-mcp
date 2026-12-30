-- 0008_company_playbook.sql
--
-- Step 10 (Skills over MCP): the per-company "company-playbook" skill is built
-- from each company's own sales targets, product terms and order sign-off steps.
-- These are PLAIN DATA a company admin edits through the update_company_playbook
-- tool — never instructions to the model. They live on the existing
-- company_settings row (one row per company, PK org_id), so they inherit the SAME
-- forced row-level security (migration 0004/0005): a company can only ever read or
-- write its own, and a query with no company set fails closed.
--
-- Nullable: a company that has set nothing yet simply has an empty playbook. The
-- length ceilings here are a backstop; the tool enforces tighter limits per field.
-- No new GRANT is needed — app_connector already has SELECT/INSERT/UPDATE/DELETE on
-- company_settings (migration 0005), and column privileges follow the table.

ALTER TABLE company_settings
	ADD COLUMN IF NOT EXISTS sales_targets  text,
	ADD COLUMN IF NOT EXISTS product_terms  text,
	ADD COLUMN IF NOT EXISTS sign_off_steps text;

ALTER TABLE company_settings
	ADD CONSTRAINT company_settings_sales_targets_len
		CHECK (sales_targets  IS NULL OR char_length(sales_targets)  <= 4000),
	ADD CONSTRAINT company_settings_product_terms_len
		CHECK (product_terms  IS NULL OR char_length(product_terms)  <= 4000),
	ADD CONSTRAINT company_settings_sign_off_steps_len
		CHECK (sign_off_steps IS NULL OR char_length(sign_off_steps) <= 4000);
