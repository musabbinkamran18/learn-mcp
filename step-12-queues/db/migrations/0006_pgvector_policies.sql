-- 0006_pgvector_policies.sql
--
-- SEARCH BY MEANING (step 8). Three things, all under the SAME forced row-level
-- security as every other business table (migration 0004), so search by meaning
-- adds no new way for one company to read another's rows:
--
--   1. the pgvector extension (the `vector` type and the cosine operator <=>);
--   2. policy_documents + policy_passages — a company's short policy documents,
--      split into one passage per numbered rule, so every answer can cite the
--      exact document and line it came from;
--   3. a description + description_embedding on products, so a product can be
--      found by the meaning of its description ("something to keep food cold").
--
-- Embeddings (the vector columns) are LEFT NULL here. They are filled on your own
-- machine by `npm run embed` (step 8 instruction 4), which calls bge-m3 on
-- Workers AI — the same model the search uses for the question, so the numbers
-- are comparable. The index (HNSW) is added later (instruction 8); at this size a
-- full scan is fast and exact, so we measure first and index when EXPLAIN says so.

-- ---- The extension ---------------------------------------------------------
-- Neon ships pgvector; CREATE EXTENSION enables it for this database. Idempotent.
CREATE EXTENSION IF NOT EXISTS vector;

-- ---- Policy documents and their passages -----------------------------------
-- A policy document is one short document for a company (its discount rules, its
-- returns policy, its credit terms). document_id is a slug chosen by the loader
-- (e.g. 'discounts'); line is the rule's number within that document. A passage
-- is one rule. version lets add_policy_document (instruction 6) replace a whole
-- document with a newer edition. Keys start with org_id, like every other table,
-- and the foreign key includes org_id so a passage can only ever belong to a
-- document in the SAME company.

CREATE TABLE policy_documents (
	org_id       text    NOT NULL,
	document_id  text    NOT NULL,                 -- slug, e.g. 'discounts'
	title        text    NOT NULL,
	version      integer NOT NULL DEFAULT 1,
	updated_at   timestamptz NOT NULL DEFAULT now(),
	PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
	org_id       text    NOT NULL,
	document_id  text    NOT NULL,
	line         integer NOT NULL,                 -- rule number within the document
	content      text    NOT NULL,
	embedding    vector(1024),                     -- NULL until `npm run embed` fills it
	PRIMARY KEY (org_id, document_id, line),
	FOREIGN KEY (org_id, document_id)
		REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- ---- Product descriptions, searchable by meaning ---------------------------
-- A plain one-sentence description per product, plus a column for its embedding.
ALTER TABLE products ADD COLUMN description           text;
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

-- One plain sentence per demo-company product, matched by name. scripts/seed.mjs
-- copies these into your own company, so your signed-in account can search them.
-- Deliberately written WITHOUT the product's own words where possible, so a
-- search by meaning ("something to keep food fresh") has to do real work.
UPDATE products SET description = CASE name
	WHEN 'A4 Paper Ream'         THEN 'A ream of 500 sheets of white A4 office printer and photocopier paper.'
	WHEN 'Stapler'               THEN 'A handheld desktop device for fastening loose sheets of paper together.'
	WHEN 'Chocolate Bar'         THEN 'A sweet milk chocolate snack bar for the retail checkout display.'
	WHEN 'Potato Chips 50g'      THEN 'A 50 gram single-serve bag of salted fried potato crisps.'
	WHEN 'Salted Biscuits'       THEN 'A packet of crunchy savoury salted crackers for snacking.'
	WHEN 'Cling Film Roll'       THEN 'A roll of clear plastic wrap for covering and keeping food fresh.'
	WHEN 'Shopping Bags'         THEN 'Reusable carrier bags for packing customer purchases at the till.'
	WHEN 'Cola 1.5L'             THEN 'A 1.5 litre bottle of fizzy cola soft drink.'
	WHEN 'Mango Juice 1L'        THEN 'A 1 litre carton of sweet mango fruit juice drink.'
	WHEN 'Mineral Water 500ml'   THEN 'A 500 millilitre bottle of still drinking water.'
	WHEN 'Dishwash Liquid 500ml' THEN 'A 500 millilitre bottle of lemon washing-up liquid for cleaning crockery.'
	WHEN 'Floor Cleaner 1L'      THEN 'A 1 litre bottle of antibacterial liquid for mopping hard floors.'
	ELSE description
END
WHERE org_id = 'demo-company';

-- ---- Grants for the least-privilege connector role -------------------------
-- The Worker (app_connector) may read and write policy rows, nothing more: no
-- DDL, no TRUNCATE (row-level security does not apply to TRUNCATE).
GRANT SELECT, INSERT, UPDATE, DELETE ON policy_documents, policy_passages TO app_connector;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM app_connector;

-- ---- Forced row-level security, identical to migration 0004 ----------------
-- ENABLE turns policies on; FORCE applies them to the table owner too, so even
-- the embed/seed scripts must set the company. The policy compares org_id with
-- the company set for the current transaction; current_setting(..., true) returns
-- NULL when nothing is set, so a query with no company fails closed.

ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE policy_passages ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages FORCE  ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_passages FOR ALL
	USING (org_id = current_setting('app.tenant_id', true))
	WITH CHECK (org_id = current_setting('app.tenant_id', true));
