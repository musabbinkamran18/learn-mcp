-- 0001_staging_flat_sales.sql
--
-- The "messy spreadsheet" we start from, on purpose.
--
-- One table, one row per order line. The customer's name/email/city and the
-- product's name/category/price are COPIED onto every single line. This is how
-- sales history often arrives from a client: a flat export with everything
-- repeated. It is easy to read and terrible to maintain — the next migrations
-- normalize it, and this file is the "before" we compare against.
--
-- Deliberate quirks baked in so the anomalies are real, not hypothetical:
--   * "Noor Traders" appears with TWO different cities (Karachi and Hyderabad)
--     — the update anomaly already happened: someone changed the city on some
--     rows but not others.
--   * A few lines pack SEVERAL products into one cell (e.g. 'A4 Paper Ream + Stapler')
--     — a first-normal-form violation (more than one value in a cell).

CREATE SCHEMA IF NOT EXISTS staging;

DROP TABLE IF EXISTS staging.flat_sales;

CREATE TABLE staging.flat_sales (
	line_id        bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
	order_id       integer       NOT NULL,
	order_date     date          NOT NULL,
	customer_name  text          NOT NULL,
	customer_email text          NOT NULL,
	customer_city  text          NOT NULL,
	product_name   text          NOT NULL,   -- some rows hold several products (1NF violation)
	category       text          NOT NULL,
	unit_price     numeric(10,2) NOT NULL,
	quantity       integer       NOT NULL
);

INSERT INTO staging.flat_sales
	(order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
VALUES
	-- ---- January ----
	(1001, '2026-01-07', 'Noor Traders',        'noor@traders.pk',       'Karachi',    'Cola 1.5L',          'Beverages',  120.00, 24),
	(1001, '2026-01-07', 'Noor Traders',        'noor@traders.pk',       'Karachi',    'Potato Chips 50g',   'Snacks',      50.00, 40),
	(1002, '2026-01-12', 'Gulberg Grocers',     'buy@gulberggrocers.pk', 'Lahore',     'Mineral Water 500ml','Beverages',   40.00, 60),
	(1003, '2026-01-21', 'F-10 Foods',          'f10@foods.pk',          'Islamabad',  'A4 Paper Ream',      'Stationery',  850.00, 5),
	(1003, '2026-01-21', 'F-10 Foods',          'f10@foods.pk',          'Islamabad',  'Chocolate Bar',      'Snacks',     100.00, 30),

	-- ---- February ----
	(1004, '2026-02-03', 'Mehran Mart',         'orders@mehranmart.pk',  'Hyderabad',  'Mango Juice 1L',     'Beverages',  180.00, 18),
	(1005, '2026-02-14', 'Clifton Cash & Carry','cnc@clifton.pk',        'Karachi',    'Dishwash Liquid 500ml','Cleaning', 220.00, 12),
	(1005, '2026-02-14', 'Clifton Cash & Carry','cnc@clifton.pk',        'Karachi',    'Floor Cleaner 1L',   'Cleaning',   260.00, 8),
	(1006, '2026-02-19', 'Gulberg Grocers',     'buy@gulberggrocers.pk', 'Lahore',     'Salted Biscuits',    'Snacks',      90.00, 50),
	(1007, '2026-02-27', 'Pindi Provisions',    'pindi@prov.pk',         'Rawalpindi', 'Cola 1.5L',          'Beverages',  120.00, 36),

	-- ---- March ----
	(1008, '2026-03-05', 'Noor Traders',        'noor@traders.pk',       'Karachi',    'Shopping Bags',      'Packaging',  150.00, 20),
	(1009, '2026-03-11', 'Model Town Stores',   'mts@modeltown.pk',      'Lahore',     'Mineral Water 500ml','Beverages',   40.00, 100),
	(1010, '2026-03-18', 'Saddar Supplies',     'saddar@supplies.pk',    'Karachi',    'A4 Paper Ream + Stapler', 'Stationery', 1150.00, 4),
	(1011, '2026-03-26', 'F-10 Foods',          'f10@foods.pk',          'Islamabad',  'Mango Juice 1L',     'Beverages',  180.00, 15),

	-- ---- April ----
	(1012, '2026-04-02', 'Mehran Mart',         'orders@mehranmart.pk',  'Hyderabad',  'Chocolate Bar',      'Snacks',     100.00, 48),
	(1013, '2026-04-09', 'Clifton Cash & Carry','cnc@clifton.pk',        'Karachi',    'Cling Film Roll',    'Packaging',  190.00, 14),
	(1014, '2026-04-17', 'Gulberg Grocers',     'buy@gulberggrocers.pk', 'Lahore',     'Cola 1.5L',          'Beverages',  120.00, 30),
	(1014, '2026-04-17', 'Gulberg Grocers',     'buy@gulberggrocers.pk', 'Lahore',     'Potato Chips 50g',   'Snacks',      50.00, 60),
	(1015, '2026-04-29', 'Pindi Provisions',    'pindi@prov.pk',         'Rawalpindi', 'Dishwash Liquid 500ml','Cleaning', 220.00, 10),

	-- ---- May ----
	(1016, '2026-05-06', 'Noor Traders',        'noor@traders.pk',       'Hyderabad',  'Cola 1.5L',          'Beverages',  120.00, 24),  -- city changed here, not above
	(1017, '2026-05-13', 'Saddar Supplies',     'saddar@supplies.pk',    'Karachi',    'Salted Biscuits',    'Snacks',      90.00, 45),
	(1018, '2026-05-20', 'Model Town Stores',   'mts@modeltown.pk',      'Lahore',     'Floor Cleaner 1L',   'Cleaning',   260.00, 9),
	(1019, '2026-05-28', 'F-10 Foods',          'f10@foods.pk',          'Islamabad',  'Shopping Bags',      'Packaging',  150.00, 25),

	-- ---- June ----
	(1020, '2026-06-04', 'Mehran Mart',         'orders@mehranmart.pk',  'Hyderabad',  'Mineral Water 500ml','Beverages',   40.00, 80),
	(1021, '2026-06-12', 'Clifton Cash & Carry','cnc@clifton.pk',        'Karachi',    'Mango Juice 1L',     'Beverages',  180.00, 22),
	(1021, '2026-06-12', 'Clifton Cash & Carry','cnc@clifton.pk',        'Karachi',    'Chocolate Bar',      'Snacks',     100.00, 36),
	(1022, '2026-06-23', 'Gulberg Grocers',     'buy@gulberggrocers.pk', 'Lahore',     'A4 Paper Ream',      'Stationery',  850.00, 6),

	-- ---- July ----
	(1023, '2026-07-01', 'Noor Traders',        'noor@traders.pk',       'Hyderabad',  'Potato Chips 50g',   'Snacks',      50.00, 70),
	(1024, '2026-07-10', 'Pindi Provisions',    'pindi@prov.pk',         'Rawalpindi', 'Cola 1.5L + Mango Juice 1L', 'Beverages', 300.00, 12),
	(1025, '2026-07-19', 'Saddar Supplies',     'saddar@supplies.pk',    'Karachi',    'Stapler',            'Stationery',  300.00, 10),
	(1026, '2026-07-27', 'Model Town Stores',   'mts@modeltown.pk',      'Lahore',     'Cling Film Roll',    'Packaging',  190.00, 18),

	-- ---- August ----
	(1027, '2026-08-05', 'F-10 Foods',          'f10@foods.pk',          'Islamabad',  'Mineral Water 500ml','Beverages',   40.00, 120),
	(1028, '2026-08-14', 'Mehran Mart',         'orders@mehranmart.pk',  'Hyderabad',  'Dishwash Liquid 500ml','Cleaning', 220.00, 16),
	(1029, '2026-08-22', 'Clifton Cash & Carry','cnc@clifton.pk',        'Karachi',    'Cola 1.5L',          'Beverages',  120.00, 48),
	(1029, '2026-08-22', 'Clifton Cash & Carry','cnc@clifton.pk',        'Karachi',    'Salted Biscuits',    'Snacks',      90.00, 40),

	-- ---- September ----
	(1030, '2026-09-03', 'Gulberg Grocers',     'buy@gulberggrocers.pk', 'Lahore',     'Chocolate Bar',      'Snacks',     100.00, 60),
	(1031, '2026-09-12', 'Noor Traders',        'noor@traders.pk',       'Hyderabad',  'Floor Cleaner 1L',   'Cleaning',   260.00, 11),
	(1032, '2026-09-21', 'Pindi Provisions',    'pindi@prov.pk',         'Rawalpindi', 'Shopping Bags',      'Packaging',  150.00, 35),
	(1033, '2026-09-29', 'Saddar Supplies',     'saddar@supplies.pk',    'Karachi',    'Mango Juice 1L',     'Beverages',  180.00, 20),

	-- ---- October ----
	(1034, '2026-10-07', 'Model Town Stores',   'mts@modeltown.pk',      'Lahore',     'A4 Paper Ream',      'Stationery',  850.00, 8),
	(1035, '2026-10-15', 'F-10 Foods',          'f10@foods.pk',          'Islamabad',  'Cola 1.5L',          'Beverages',  120.00, 40),
	(1036, '2026-10-24', 'Mehran Mart',         'orders@mehranmart.pk',  'Hyderabad',  'Potato Chips 50g',   'Snacks',      50.00, 90),
	(1036, '2026-10-24', 'Mehran Mart',         'orders@mehranmart.pk',  'Hyderabad',  'Chocolate Bar',      'Snacks',     100.00, 30),

	-- ---- November ----
	(1037, '2026-11-04', 'Clifton Cash & Carry','cnc@clifton.pk',        'Karachi',    'Cling Film Roll',    'Packaging',  190.00, 22),
	(1038, '2026-11-13', 'Gulberg Grocers',     'buy@gulberggrocers.pk', 'Lahore',     'Mineral Water 500ml','Beverages',   40.00, 150),
	(1039, '2026-11-22', 'Noor Traders',        'noor@traders.pk',       'Hyderabad',  'Dishwash Liquid 500ml','Cleaning', 220.00, 18),
	(1040, '2026-11-30', 'Pindi Provisions',    'pindi@prov.pk',         'Rawalpindi', 'Salted Biscuits',    'Snacks',      90.00, 55),

	-- ---- December ----
	(1041, '2026-12-08', 'Saddar Supplies',     'saddar@supplies.pk',    'Karachi',    'Cola 1.5L',          'Beverages',  120.00, 60),
	(1042, '2026-12-16', 'Model Town Stores',   'mts@modeltown.pk',      'Lahore',     'Mango Juice 1L',     'Beverages',  180.00, 28),
	(1042, '2026-12-16', 'Model Town Stores',   'mts@modeltown.pk',      'Lahore',     'Chocolate Bar',      'Snacks',     100.00, 44),
	(1043, '2026-12-22', 'F-10 Foods',          'f10@foods.pk',          'Islamabad',  'Shopping Bags',      'Packaging',  150.00, 40);
