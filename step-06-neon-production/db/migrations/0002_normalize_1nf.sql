-- 0002_normalize_1nf.sql
--
-- FIRST NORMAL FORM (1NF): one value per cell, no repeating groups.
--
-- Rule broken: `product_name` holds more than one product in a few rows
--   * line for order 1010: 'A4 Paper Ream + Stapler'  (price 1150.00 = 850 + 300)
--   * line for order 1024: 'Cola 1.5L + Mango Juice 1L' (price 300.00 = 120 + 180)
-- A cell that holds "A + B" can't be grouped, filtered or priced per product.
--
-- Fix: produce an atomic working table, staging.sales_atomic, with exactly one
-- product per row. We copy every already-atomic row unchanged, then replace the
-- two packed rows with their individual products at their catalog prices.
-- (In the real world you would fix this at the source; here we know the parts.)

DROP TABLE IF EXISTS staging.sales_atomic;

CREATE TABLE staging.sales_atomic AS
SELECT order_id, order_date, customer_name, customer_email, customer_city,
       product_name, category, unit_price, quantity
FROM staging.flat_sales
WHERE product_name NOT LIKE '%+%';

-- Split the two packed cells into atomic rows.
INSERT INTO staging.sales_atomic
	(order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
VALUES
	(1010, '2026-03-18', 'Saddar Supplies',  'saddar@supplies.pk', 'Karachi',    'A4 Paper Ream',  'Stationery', 850.00, 4),
	(1010, '2026-03-18', 'Saddar Supplies',  'saddar@supplies.pk', 'Karachi',    'Stapler',        'Stationery', 300.00, 4),
	(1024, '2026-07-10', 'Pindi Provisions', 'pindi@prov.pk',      'Rawalpindi', 'Cola 1.5L',      'Beverages',  120.00, 12),
	(1024, '2026-07-10', 'Pindi Provisions', 'pindi@prov.pk',      'Rawalpindi', 'Mango Juice 1L', 'Beverages',  180.00, 12);
