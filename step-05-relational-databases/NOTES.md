# Step 05 notes: Relational Databases and Normal Forms with Neon

Live server: https://learn-mcp-step-05.musab-odyssey.workers.dev/mcp
Route: FDE Hackathon
Hours: in class 0 · at home 3 · total 3

## What I built and how to run it

The notes server from step 4 now has a real **business database**: **Neon Postgres**.
Auth stays in **D1** (users, sessions, orgs); the KV notes are being replaced by
**sales data**. The server reaches Neon with **node-postgres (`pg`)** — the driver Neon
recommends with Hyperdrive, which step 6 adds — and all schema changes go through
**numbered SQL migrations** applied by a small runner in this project.

Run it:

```
cd step-05-relational-databases
npm install
npm run migrate    # apply db/migrations/*.sql in order to the Neon branch in .dev.vars
npm run seed -- <org_id>   # copy the demo company's data into my own company
npm run dev        # local Worker
npm test           # tests
npm run deploy     # deploy
```

`DATABASE_URL` (the Neon connection string) is a secret: local in `.dev.vars`,
deployed via `cf workers secrets update DATABASE_URL`. One **Neon branch per step**:
this step uses `step-05`, with `step-05-dev` for experiments.

## Normalizing the flat spreadsheet: 1NF → 2NF → 3NF

**The "before".** Migration `0001` loads `staging.flat_sales`: one row per order line,
with the customer's name/email/city and the product's name/category/price copied onto
**every** row. That flat shape causes three anomalies, which I reproduced with queries:

- **Update anomaly** — `Noor Traders` appeared in **two cities** (Karachi on 3 lines,
  Hyderabad on 4): their city was changed on newer orders but not older ones, and
  nothing keeps the copies in step.
- **Insert anomaly** — trying to record a new product on its own was **rejected**
  (`order_id` is NOT NULL): a product can only exist attached to an order line.
- **Delete anomaly** — deleting `Pindi Provisions`' orders left **0 rows** with their
  email and city: their details lived only inside order lines.

**1NF — one value per cell (migration `0002`).**
Rule broken: `product_name` packed two products into one cell on two rows
(`'A4 Paper Ream + Stapler'`, `'Cola 1.5L + Mango Juice 1L'`). A packed cell can't be
grouped, filtered or priced per product. Fix: `staging.sales_atomic`, one product per row.

**2NF — every non-key fact depends on the whole key (migration `0003`).**
Read a line as keyed by `(order_id, product_id)`. `product_name`, `category` and the
catalog price depend on the **product alone** (half the key) → moved to `products` and
`categories`. `order_date` and the customer depend on the **order alone** → moved to
`orders`. What truly depends on the whole `(order, product)` pair — `quantity` and the
price paid — stays in `order_items`.

**3NF — no non-key fact depends on another non-key fact (migration `0003`).**
A customer's `email`/`city` depend on the **customer**, not the order → `customers`
(this is what fixed the two-cities bug: one city per customer, resolved to their latest
order). A category name depends on the **category**, not the product → `categories`.

**A copy on purpose.** `order_items.unit_price` is the price **at the time of sale** — a
fact about the sale, not today's catalog price. It stays on the line even though
`products.list_price` exists, so last year's invoices never change when a price rises.
This is a documented exception to 3NF, not an oversight.

**Tenancy.** Every table carries `org_id`, every primary key **starts with** `org_id`,
and every foreign key **includes** `org_id` — e.g. `orders` is keyed by
`(org_id, order_id)` and `order_items` points at it by `(org_id, order_id)`. A row can
only ever reference another row in the **same** company, so no query can cross companies.

Result (demo company): 5 categories, 12 products, 8 customers, 43 orders, 53 order items.

## ER diagram

```mermaid
erDiagram
    CATEGORIES ||--o{ PRODUCTS    : "groups"
    CUSTOMERS  ||--o{ ORDERS      : "places"
    ORDERS     ||--o{ ORDER_ITEMS : "contains"
    PRODUCTS   ||--o{ ORDER_ITEMS : "appears in"

    CATEGORIES {
        text    org_id      PK
        integer category_id PK
        text    name
    }
    PRODUCTS {
        text    org_id      PK
        integer product_id  PK
        text    name
        integer category_id FK
        numeric list_price
    }
    CUSTOMERS {
        text    org_id      PK
        integer customer_id PK
        text    name
        text    email
        text    city
    }
    ORDERS {
        text    org_id      PK
        integer order_id    PK
        integer customer_id FK
        date    order_date
    }
    ORDER_ITEMS {
        text    org_id      PK
        integer order_id    PK
        integer product_id  PK
        integer quantity
        numeric unit_price
    }
```

## Tenant isolation (how I checked it)

Business rows carry `org_id` and every key/foreign key includes it, so a company can
only reach its own rows. The read-only tools (instruction 6) scope every query to the
signed-in user's company, resolved from the verified token — no tool takes an org or
user id as input. The sample data lives under `demo-company`; `npm run seed` copies it
into my own company so my signed-in account sees numbers without exposing anyone else's.

## Practice

Practice: 1 C, 2 C, 3 B, 4 D, 5 A, 6 C, 7 A, 8 A, 9 A, 10 D, 11 B, 12 A, 13 C, 14 B, 15 D

## Reflection

- **What I learned:** Normal forms finally clicked when I saw the anomalies for real instead of reading about them — the same customer (Noor Traders) showing two different cities, not being able to add a product without a fake order, and a customer's details disappearing when I deleted their orders. The fix is one idea: keep each fact in one place. I also learned why the tools run **fixed SQL** I wrote (the model picks a named question, it never writes SQL), why I keep `unit_price` on the order line as a copy on purpose, and that it's worth giving each step its **own Neon branch**.
- **What was hard, and how I got past it:** The database design wasn't the hard part — the plumbing was. I kept mixing up my two Neon branches and first seeded my company into the **dev** branch while my live server reads the **step-05** branch, so my account saw no data. I got past it by actually understanding which branch the deployed Worker uses (the `DATABASE_URL` secret) and seeding that one. Getting `pg` to connect from the Worker, and deploying a brand-new Worker that needs all its secrets up front, also took some figuring out.
- **What I will learn next on my own:** Row-level security in Postgres (step 6), so isolation is enforced by the database itself and not just by me remembering to put `org_id` in every query, plus Hyperdrive in front of Neon.
