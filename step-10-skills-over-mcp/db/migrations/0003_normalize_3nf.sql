-- 0003_normalize_3nf.sql
--
-- SECOND and THIRD NORMAL FORM: put each fact in the one table it describes,
-- and make every row owned by a company (org_id, the tenant from step 4).
--
-- Think of the flat line as keyed by (order_id, product_id):
--
-- 2NF — every non-key fact must depend on the WHOLE key.
--   * product_name, category, catalog price depend on the PRODUCT alone
--     (half the key) -> move to `products` (and `categories`).
--   * order_date, the customer depend on the ORDER alone -> move to `orders`.
--   What's left that depends on the whole (order, product) pair is the line
--   itself: quantity and the price paid. Those stay in `order_items`.
--
-- 3NF — no non-key fact may depend on another non-key fact (no transitive deps).
--   * a customer's email and city depend on the CUSTOMER, not the order
--     -> move to `customers`. (This is what caused "Noor Traders in two cities":
--      we now store one city per customer, resolved to their latest order.)
--   * a category name depends on the CATEGORY, not the product
--     -> move to `categories`.
--
-- A COPY ON PURPOSE: order_items.unit_price is the price at the time of sale.
--   It must not change when the catalog price changes later, so it is stored on
--   the line even though products already has a list_price. This is a deliberate,
--   documented exception, not an oversight.
--
-- TENANCY: every table carries org_id, every primary key starts with org_id, and
--   every foreign key includes org_id — so a row can only ever reference another
--   row in the SAME company. No query can cross companies by accident.

-- ---- Tables ----------------------------------------------------------------

CREATE TABLE categories (
	org_id      text    NOT NULL,
	category_id integer NOT NULL,
	name        text    NOT NULL,
	PRIMARY KEY (org_id, category_id),
	UNIQUE (org_id, name)
);

CREATE TABLE products (
	org_id      text          NOT NULL,
	product_id  integer       NOT NULL,
	name        text          NOT NULL,
	category_id integer       NOT NULL,
	list_price  numeric(10,2) NOT NULL CHECK (list_price >= 0),
	PRIMARY KEY (org_id, product_id),
	UNIQUE (org_id, name),
	FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id)
);

CREATE TABLE customers (
	org_id      text    NOT NULL,
	customer_id integer NOT NULL,
	name        text    NOT NULL,
	email       text    NOT NULL,
	city        text    NOT NULL,
	PRIMARY KEY (org_id, customer_id),
	UNIQUE (org_id, email)
);

CREATE TABLE orders (
	org_id      text    NOT NULL,
	order_id    integer NOT NULL,
	customer_id integer NOT NULL,
	order_date  date    NOT NULL,
	PRIMARY KEY (org_id, order_id),
	FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

CREATE TABLE order_items (
	org_id     text          NOT NULL,
	order_id   integer       NOT NULL,
	product_id integer       NOT NULL,
	quantity   integer       NOT NULL CHECK (quantity > 0),
	unit_price numeric(10,2) NOT NULL CHECK (unit_price >= 0),  -- price at time of sale (copy on purpose)
	PRIMARY KEY (org_id, order_id, product_id),
	FOREIGN KEY (org_id, order_id)   REFERENCES orders   (org_id, order_id),
	FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

-- ---- Load the sample data into a demo company ------------------------------
-- org_id = 'demo-company'. A seed script (scripts/seed.mjs) later copies these
-- rows into your own company so your signed-in account sees real numbers.

-- categories: one row per distinct category name.
INSERT INTO categories (org_id, category_id, name)
SELECT 'demo-company', DENSE_RANK() OVER (ORDER BY category), category
FROM (SELECT DISTINCT category FROM staging.sales_atomic) c;

-- products: one row per product, linked to its category, with the catalog price.
INSERT INTO products (org_id, product_id, name, category_id, list_price)
SELECT 'demo-company',
       DENSE_RANK() OVER (ORDER BY p.product_name),
       p.product_name,
       cat.category_id,
       p.list_price
FROM (
	SELECT product_name, category, MAX(unit_price) AS list_price
	FROM staging.sales_atomic
	GROUP BY product_name, category
) p
JOIN categories cat ON cat.org_id = 'demo-company' AND cat.name = p.category;

-- customers: one row per customer (by email). The two-cities conflict is RESOLVED
-- here: DISTINCT ON keeps each customer's most recent order's city.
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT 'demo-company',
       DENSE_RANK() OVER (ORDER BY c.customer_email),
       c.customer_name, c.customer_email, c.customer_city
FROM (
	SELECT DISTINCT ON (customer_email)
	       customer_email, customer_name, customer_city, order_date
	FROM staging.sales_atomic
	ORDER BY customer_email, order_date DESC
) c;

-- orders: one row per order, pointing at its customer.
INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT 'demo-company', o.order_id, cust.customer_id, o.order_date
FROM (
	SELECT DISTINCT order_id, order_date, customer_email
	FROM staging.sales_atomic
) o
JOIN customers cust ON cust.org_id = 'demo-company' AND cust.email = o.customer_email;

-- order_items: one row per (order, product). Quantities are summed in case a
-- product appears twice in the same order, so the composite key stays unique.
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT 'demo-company', s.order_id, pr.product_id, SUM(s.quantity), MAX(s.unit_price)
FROM staging.sales_atomic s
JOIN products pr ON pr.org_id = 'demo-company' AND pr.name = s.product_name
GROUP BY s.order_id, pr.product_id;
