# Step 05 notes: relational design on Neon

Live MCP URL: **https://learn-mcp-step-05.proximalinkpk.workers.dev/mcp**

The business database is Neon Postgres (HTTP driver `@neondatabase/serverless`),
because a Worker cannot open a raw TCP connection. Sign-in data stays in D1.
The four KV notes tools, the `note://` resources, the `summarize_notes` prompt
and the `NOTES` binding are gone. Auth, the caller identity and
`list_company_members` are unchanged.

## Migrations

Applied in filename order by `db/migrate.mjs`, which records each file and its
SHA-256 in `public.schema_migrations`. Already-applied files are skipped; an
edited file stops the run. Each file runs in one transaction with its record.

| File | What it does |
| --- | --- |
| `001_flat_sales.sql` | `staging.flat_sales`, 128 rows, 48 orders, one year (2025) for `org_demo` |
| `002_first_normal_form.sql` | `staging.flat_sales_1nf`, one product per row (144 rows) |
| `003_second_normal_form.sql` | `orders_2nf` and `order_items_2nf` |
| `004_third_normal_form.sql` | final `customers`, `categories`, `products`, `orders`, `order_items` |

Commands:

```text
npm run db:migrate        # DATABASE_URL
npm run db:migrate:test   # DATABASE_URL_TEST
npm run db:seed-user -- <orgId>
```

## 1NF to 3NF walkthrough

### First normal form: one value per cell

Rule: each cell holds one value, and there are no repeating groups.

Offending columns in `staging.flat_sales`: **`product_name`, `category_name`,
`quantity`, `unit_price`**. For example `ORD-2025-0006` holds three product
names, three categories, three quantities and three prices in one row.

`002_first_normal_form.sql` splits those four cells with
`string_to_array` + `unnest` into `staging.flat_sales_1nf`, one row per product,
and casts quantity and price to `integer` and `numeric(10,2)`. Customer and
product facts are still repeated on every row, so this is only 1NF.

### Second normal form: every column depends on the whole key

Rule: in a table with a composite key, every non-key column depends on the
whole key, not part of it.

`flat_sales_1nf` has no line key because four product columns occupy the line,
and `product_name`, `category_name`, `quantity` and `unit_price` are facts about
a product line, not about the order. `003_second_normal_form.sql` introduces the
natural key:

- `orders_2nf` key `(org_id, order_id)`: customer name, email, city, order date,
  status. These depend on the order.
- `order_items_2nf` key `(org_id, order_id, line_no)`: product name, category,
  quantity, unit price. These depend on the line.

The customer columns no longer repeat on every line. Product facts still repeat
on every line they are sold on, which 2NF does not fix.

### Third normal form: no column depends on another non-key column

Rule: every non-key column depends only on the key, so each fact is stored once
in the table it describes.

`order_items_2nf.product_name`, `category_name` and the catalog price describe
the product, not the line: a non-key column (`product_name`) determines other
non-key columns (`category_name`, price). Customer address is likewise a fact
about the customer, not the order.

`004_third_normal_form.sql` creates:

- `customers`, key `(org_id, customer_id)`, `UNIQUE (org_id, email)`
- `categories`, key `(org_id, category_id)`, `UNIQUE (org_id, name)`
- `products`, key `(org_id, product_id)`, `FOREIGN KEY (org_id, category_id)`,
  `UNIQUE (org_id, name)`, `CHECK (price >= 0)`
- `orders`, key `(org_id, order_id)`, `FOREIGN KEY (org_id, customer_id)`,
  `CHECK (status IN (...))`
- `order_items`, key `(org_id, order_id, line_no)`,
  `FOREIGN KEY (org_id, order_id)`, `FOREIGN KEY (org_id, product_id)`,
  `CHECK (quantity > 0)`, `CHECK (unit_price >= 0)`

Every key starts with `org_id`, and every foreign key carries `org_id`, so a row
cannot point at another company's row. The flat table had one customer
(`multancorner@example.com`) with two cities, `Multan` and `Multan City`, an
update anomaly. The migration keeps the city from that customer's most recent
order.

### The copy we keep on purpose

`order_items.unit_price` is a deliberate copy. It is the price the customer
actually paid; the catalog `products.price` is the product's current price. If a
price change rewrote history, past invoices and revenue would change too. That
is a copy on purpose, not a 3NF mistake.

## ER diagram

```mermaid
erDiagram
    CUSTOMERS ||--o{ ORDERS : places
    CATEGORIES ||--o{ PRODUCTS : groups
    PRODUCTS ||--o{ ORDER_ITEMS : appears_in
    ORDERS ||--o{ ORDER_ITEMS : contains

    CUSTOMERS {
        text org_id PK
        text customer_id PK
        text name
        text email
        text city
    }
    CATEGORIES {
        text org_id PK
        text category_id PK
        text name
    }
    PRODUCTS {
        text org_id PK
        text product_id PK
        text category_id FK
        text name
        numeric price
    }
    ORDERS {
        text org_id PK
        text order_id PK
        text customer_id FK
        date order_date
        text status
    }
    ORDER_ITEMS {
        text org_id PK
        text order_id PK
        int line_no PK
        text product_id FK
        int quantity
        numeric unit_price
    }
```

## Read-only tools

All three are `readOnlyHint: true`, `destructiveHint: false`, and take the
company only from the verified token.

- `describe_schema`: tables, columns, keys and constraints from
  `information_schema.columns` and `pg_constraint`.
- `answer_business_question`: exactly ten named questions, each fixed SQL with
  `org_id = $1`. No SQL from the model.
- `compare_designs`: runs `monthly_revenue`, `top_products` or `best_customers`
  against `staging.flat_sales` and the normalized tables, then reports the
  mismatches and the 1NF, update, insert and delete anomalies.

## Verification and results

Applied to the dev and test Neon databases:

```text
npm run db:migrate        -> apply 001, 002, 003, 004; rerun: 0 applied, 4 already applied
npm run db:migrate:test   -> apply 001, 002, 003, 004
```

Seed into a signed-in company:

```text
npm run db:seed-user -- <orgId>
  customers: 12, categories: 6, products: 20, orders: 48, order_items: 144
```

Typecheck and tests:

```text
npm run typecheck -> wrangler types && tsc, no errors
npm test          -> 20 passed (1 file)
```

The suite covers: all migrations applied and 128 flat rows / 144 order items,
401 without a token, the four tools, `describe_schema` keys, each of the ten
questions returning its shape, schema rejection of an unknown question and an
out-of-range limit, `compare_designs` anomalies, cross-tenant exclusion (a second
org's row never appears in the first org's ten answers), and the admin-only
member list.

Live Worker, with a real OAuth access token:

```text
unauth /mcp                       -> 401
tools/list                        -> 4 tools, readOnlyHint true on all
describe_schema                   -> 7 tables: public.customers, categories,
                                     products, orders, order_items;
                                     staging.flat_sales, flat_sales_1nf
monthly_revenue                   -> 12 rows, total 4098.87
product_price_list (isolation)    -> 20 rows, probe product absent
sales_by_city (isolation)         -> 6 rows, probe city absent
```

The isolation probe lives under `org_isolation_probe`; it has one customer,
product, order and line in the database, and neither tenant answer contains it.

## Client proof

ChatGPT (free) connected as Stockroom 05 and rendered the orders table from `list_orders` with real seeded rows. Screenshot in `chatgpt.png`.
