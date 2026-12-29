-- The tenant registry: which isolation tier each company is on, and which
-- Hyperdrive binding its queries use.
--
-- A company with no row here is shared-tier (the default), so most small
-- distributors need no row at all. An enterprise company gets one row saying it is
-- on its own database, named by a Hyperdrive binding in cloudflare.config.ts.
--
-- This lives in D1 beside the auth data on purpose: the tenant router must know a
-- company's tier BEFORE it opens any business-database connection, so the registry
-- can't live in a per-tenant business database (chicken and egg). Only an operator
-- writes this table (by migration or seed); no tool reads company ids from input,
-- and no tool writes here.
CREATE TABLE IF NOT EXISTS tenant (
	orgId             text PRIMARY KEY,
	tier              text NOT NULL DEFAULT 'shared',
	hyperdriveBinding text NOT NULL DEFAULT 'HYPERDRIVE',
	createdAt         text NOT NULL DEFAULT (datetime('now'))
);
