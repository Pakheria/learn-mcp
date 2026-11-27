import { z } from "zod";
import type { Queryable } from "./db";

/**
 * The ten questions the model may ask. Each one maps to SQL written and
 * reviewed here, never to SQL the model supplies. Every query filters
 * `org_id = $1`, so a company can only ever read its own rows.
 */
export const businessQuestionSchema = z.enum([
  "monthly_revenue",
  "top_products",
  "best_customers",
  "revenue_by_category",
  "average_order_value",
  "orders_by_status",
  "top_customers_by_orders",
  "sales_by_city",
  "month_over_month_growth",
  "product_price_list",
]);

export type BusinessQuestion = z.infer<typeof businessQuestionSchema>;

/** Which optional input a question takes, if any. */
type Parameter = "limit" | "months" | undefined;

interface Query {
  sql: string;
  parameter: Parameter;
}

const QUERIES: Record<BusinessQuestion, Query> = {
  monthly_revenue: {
    parameter: "months",
    sql: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS month,
                 round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue,
                 count(DISTINCT o.order_id)::int AS orders
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
           GROUP BY 1
           ORDER BY 1 DESC
           LIMIT $2`,
  },
  top_products: {
    parameter: "limit",
    sql: `SELECT p.name AS product,
                 c.name AS category,
                 sum(oi.quantity)::int AS units_sold,
                 round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue
            FROM order_items oi
            JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
            JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
            JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
           GROUP BY p.name, c.name
           ORDER BY sum(oi.quantity * oi.unit_price) DESC, p.name
           LIMIT $2`,
  },
  best_customers: {
    parameter: "limit",
    sql: `SELECT cu.name AS customer,
                 cu.city,
                 count(DISTINCT o.order_id)::int AS orders,
                 round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
            JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
           GROUP BY cu.name, cu.city
           ORDER BY sum(oi.quantity * oi.unit_price) DESC, cu.name
           LIMIT $2`,
  },
  revenue_by_category: {
    parameter: undefined,
    sql: `SELECT c.name AS category,
                 count(DISTINCT o.order_id)::int AS orders,
                 sum(oi.quantity)::int AS units_sold,
                 round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue
            FROM order_items oi
            JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
            JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
            JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
           GROUP BY c.name
           ORDER BY sum(oi.quantity * oi.unit_price) DESC`,
  },
  average_order_value: {
    parameter: undefined,
    sql: `WITH order_totals AS (
            SELECT o.order_id, sum(oi.quantity * oi.unit_price) AS total
              FROM orders o
              JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
             WHERE o.org_id = $1 AND o.status <> 'cancelled'
             GROUP BY o.order_id
          )
          SELECT count(*)::int AS orders,
                 round(avg(total), 2)::text AS average_order_value,
                 round(sum(total), 2)::text AS revenue
            FROM order_totals`,
  },
  orders_by_status: {
    parameter: undefined,
    sql: `SELECT o.status,
                 count(DISTINCT o.order_id)::int AS orders,
                 round(sum(oi.quantity * oi.unit_price), 2)::text AS value
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
           WHERE o.org_id = $1
           GROUP BY o.status
           ORDER BY o.status`,
  },
  top_customers_by_orders: {
    parameter: "limit",
    sql: `SELECT cu.name AS customer,
                 cu.city,
                 count(DISTINCT o.order_id)::int AS orders,
                 round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
            JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
           GROUP BY cu.name, cu.city
           ORDER BY count(DISTINCT o.order_id) DESC, cu.name
           LIMIT $2`,
  },
  sales_by_city: {
    parameter: undefined,
    sql: `SELECT cu.city,
                 count(DISTINCT cu.customer_id)::int AS customers,
                 count(DISTINCT o.order_id)::int AS orders,
                 round(sum(oi.quantity * oi.unit_price), 2)::text AS revenue
            FROM orders o
            JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
            JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
           WHERE o.org_id = $1 AND o.status <> 'cancelled'
           GROUP BY cu.city
           ORDER BY sum(oi.quantity * oi.unit_price) DESC`,
  },
  month_over_month_growth: {
    parameter: "months",
    sql: `WITH monthly AS (
            SELECT date_trunc('month', o.order_date) AS month,
                   sum(oi.quantity * oi.unit_price) AS revenue
              FROM orders o
              JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
             WHERE o.org_id = $1 AND o.status <> 'cancelled'
             GROUP BY 1
          ),
          growth AS (
            SELECT month,
                   revenue,
                   lag(revenue) OVER (ORDER BY month) AS previous
              FROM monthly
          )
          SELECT to_char(month, 'YYYY-MM') AS month,
                 round(revenue, 2)::text AS revenue,
                 CASE
                   WHEN previous IS NULL OR previous = 0 THEN NULL
                   ELSE round((revenue - previous) / previous * 100, 2)::text
                 END AS growth_percent
            FROM growth
           ORDER BY month DESC
           LIMIT $2`,
  },
  product_price_list: {
    parameter: undefined,
    sql: `SELECT c.name AS category,
                 p.name AS product,
                 p.price::text AS catalog_price,
                 round(min(oi.unit_price), 2)::text AS lowest_sale_price,
                 count(oi.line_no)::int AS times_sold
            FROM products p
            JOIN categories c ON c.org_id = p.org_id AND c.category_id = p.category_id
            LEFT JOIN order_items oi ON oi.org_id = p.org_id AND oi.product_id = p.product_id
           WHERE p.org_id = $1
           GROUP BY c.name, p.name, p.price
           ORDER BY c.name, p.name`,
  },
};

export type Row = Record<string, string | number | null>;

export async function runQuestion(
  db: Queryable,
  question: BusinessQuestion,
  orgId: string,
  options: { limit: number; monthsBack: number },
): Promise<Row[]> {
  const query = QUERIES[question];
  const params =
    query.parameter === undefined
      ? [orgId]
      : [orgId, query.parameter === "limit" ? options.limit : options.monthsBack];
  const { rows } = await db.query(query.sql, params);
  return rows as Row[];
}

/**
 * Schema metadata is the same for every company, so it is not filtered by
 * org_id. It reads pg_catalog and information_schema, never table data.
 */
const COLUMNS_SQL = `SELECT table_schema, table_name, column_name, data_type,
                            is_nullable, column_default, ordinal_position
                       FROM information_schema.columns
                      WHERE table_schema IN ('public', 'staging')
                        AND NOT (table_schema = 'public' AND table_name = 'schema_migrations')
                      ORDER BY table_schema, table_name, ordinal_position`;

const CONSTRAINTS_SQL = `SELECT n.nspname AS table_schema,
                                c.relname AS table_name,
                                con.conname AS constraint_name,
                                con.contype AS constraint_type,
                                pg_get_constraintdef(con.oid) AS definition
                           FROM pg_constraint con
                           JOIN pg_class c ON c.oid = con.conrelid
                           JOIN pg_namespace n ON n.oid = c.relnamespace
                          WHERE n.nspname IN ('public', 'staging')
                            AND NOT (n.nspname = 'public' AND c.relname = 'schema_migrations')
                          ORDER BY n.nspname, c.relname, con.conname`;

interface ColumnRow {
  table_schema: string;
  table_name: string;
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default: string | null;
  ordinal_position: number;
}

interface ConstraintRow {
  table_schema: string;
  table_name: string;
  constraint_name: string;
  constraint_type: string;
  definition: string;
}

export interface TableDescription {
  schema: string;
  table: string;
  columns: Array<{
    name: string;
    type: string;
    nullable: boolean;
    default: string | null;
  }>;
  constraints: Array<{ name: string; type: string; definition: string }>;
}

const CONSTRAINT_TYPE: Record<string, string> = {
  p: "primary key",
  f: "foreign key",
  u: "unique",
  c: "check",
};

export async function describeSchema(
  db: Queryable,
): Promise<TableDescription[]> {
  const [columnResult, constraintResult] = await Promise.all([
    db.query(COLUMNS_SQL),
    db.query(CONSTRAINTS_SQL),
  ]);
  const columns = columnResult.rows as unknown as ColumnRow[];
  const constraints = constraintResult.rows as unknown as ConstraintRow[];

  const tables = new Map<string, TableDescription>();
  for (const column of columns) {
    const key = `${column.table_schema}.${column.table_name}`;
    let table = tables.get(key);
    if (table === undefined) {
      table = {
        schema: column.table_schema,
        table: column.table_name,
        columns: [],
        constraints: [],
      };
      tables.set(key, table);
    }
    table.columns.push({
      name: column.column_name,
      type: column.data_type,
      nullable: column.is_nullable === "YES",
      default: column.column_default,
    });
  }

  for (const constraint of constraints) {
    const table = tables.get(
      `${constraint.table_schema}.${constraint.table_name}`,
    );
    if (table === undefined) continue;
    table.constraints.push({
      name: constraint.constraint_name,
      type: CONSTRAINT_TYPE[constraint.constraint_type] ?? constraint.constraint_type,
      definition: constraint.definition,
    });
  }

  return [...tables.values()];
}

/** A line expanded from staging.flat_sales, so both designs count the same units. */
const FLAT_LINES = `WITH lines AS (
    SELECT f.org_id, f.order_id, f.order_date, f.customer_email, f.customer_name,
           parts.product_name,
           trim(parts.quantity)::integer AS quantity,
           trim(parts.unit_price)::numeric(10, 2) AS unit_price
      FROM staging.flat_sales f
      CROSS JOIN LATERAL unnest(
        string_to_array(f.product_name, ', '),
        string_to_array(f.category_name, ', '),
        string_to_array(f.quantity, ', '),
        string_to_array(f.unit_price, ', ')
      ) AS parts(product_name, category_name, quantity, unit_price)
     WHERE f.org_id = $1 AND f.status <> 'cancelled'
  )`;

const COMPARISON_QUESTIONS = [
  "monthly_revenue",
  "top_products",
  "best_customers",
] as const;

type ComparisonQuestion = (typeof COMPARISON_QUESTIONS)[number];

export interface ComparisonResult {
  question: ComparisonQuestion;
  matches: boolean;
  normalized: Row[];
  flat: Row[];
  mismatches: Array<{ key: string; normalized: string; flat: string }>;
}

const NORMALIZED_COMPARISONS: Record<ComparisonQuestion, string> = {
  monthly_revenue: `SELECT to_char(date_trunc('month', o.order_date), 'YYYY-MM') AS key,
                           round(sum(oi.quantity * oi.unit_price), 2)::text AS value
                      FROM orders o
                      JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                     WHERE o.org_id = $1 AND o.status <> 'cancelled'
                     GROUP BY 1 ORDER BY 1 DESC LIMIT 12`,
  top_products: `SELECT p.name AS key,
                        round(sum(oi.quantity * oi.unit_price), 2)::text AS value
                   FROM order_items oi
                   JOIN orders o ON o.org_id = oi.org_id AND o.order_id = oi.order_id
                   JOIN products p ON p.org_id = oi.org_id AND p.product_id = oi.product_id
                  WHERE o.org_id = $1 AND o.status <> 'cancelled'
                  GROUP BY p.name
                  ORDER BY sum(oi.quantity * oi.unit_price) DESC, p.name LIMIT 5`,
  best_customers: `SELECT cu.email AS key,
                          round(sum(oi.quantity * oi.unit_price), 2)::text AS value
                     FROM orders o
                     JOIN order_items oi ON oi.org_id = o.org_id AND oi.order_id = o.order_id
                     JOIN customers cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
                    WHERE o.org_id = $1 AND o.status <> 'cancelled'
                    GROUP BY cu.email
                    ORDER BY sum(oi.quantity * oi.unit_price) DESC, cu.email LIMIT 5`,
};

const FLAT_COMPARISONS: Record<ComparisonQuestion, string> = {
  monthly_revenue: `${FLAT_LINES}
                    SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS key,
                           round(sum(quantity * unit_price), 2)::text AS value
                      FROM lines GROUP BY 1 ORDER BY 1 DESC LIMIT 12`,
  top_products: `${FLAT_LINES}
                 SELECT product_name AS key,
                        round(sum(quantity * unit_price), 2)::text AS value
                   FROM lines GROUP BY product_name
                   ORDER BY sum(quantity * unit_price) DESC, product_name LIMIT 5`,
  best_customers: `${FLAT_LINES}
                   SELECT customer_email AS key,
                          round(sum(quantity * unit_price), 2)::text AS value
                     FROM lines GROUP BY customer_email
                     ORDER BY sum(quantity * unit_price) DESC, customer_email LIMIT 5`,
};

async function compareQuestion(
  db: Queryable,
  question: ComparisonQuestion,
  orgId: string,
): Promise<ComparisonResult> {
  const [normalizedResult, flatResult] = await Promise.all([
    db.query(NORMALIZED_COMPARISONS[question], [orgId]),
    db.query(FLAT_COMPARISONS[question], [orgId]),
  ]);
  const normalizedRows = normalizedResult.rows as Row[];
  const flatRows = flatResult.rows as Row[];

  const toMap = (rows: Row[]) =>
    new Map(rows.map((row) => [String(row.key), String(row.value)]));
  const normalized = toMap(normalizedRows);
  const flat = toMap(flatRows);
  const keys = [...new Set([...normalized.keys(), ...flat.keys()])].sort();
  const mismatches = keys
    .filter((key) => normalized.get(key) !== flat.get(key))
    .map((key) => ({
      key,
      normalized: normalized.get(key) ?? "missing",
      flat: flat.get(key) ?? "missing",
    }));

  return {
    question,
    matches: mismatches.length === 0,
    normalized: normalizedRows,
    flat: flatRows,
    mismatches,
  };
}

export interface Anomalies {
  firstNormalForm: { multiValueCells: number };
  update: {
    customersWithTwoCities: number;
    examples: Array<{ email: string; cities: string[] }>;
  };
  insert: { customersInFlat: number; productsInFlat: number };
  delete: { customersWithOneOrder: number; productsWithOneLine: number };
}

/** The counts behind the anomalies, each filtered to one company. */
const ANOMALY_SQL = {
  multiValue: `SELECT count(*)::int AS n
                 FROM staging.flat_sales
                WHERE org_id = $1
                  AND (product_name LIKE '%,%' OR category_name LIKE '%,%'
                       OR quantity LIKE '%,%' OR unit_price LIKE '%,%')`,
  cities: `SELECT customer_email AS email, array_agg(DISTINCT customer_city) AS cities
             FROM staging.flat_sales
            WHERE org_id = $1
            GROUP BY customer_email
           HAVING count(DISTINCT customer_city) > 1
            ORDER BY customer_email`,
  insertCounts: `SELECT (SELECT count(DISTINCT customer_email)
                           FROM staging.flat_sales WHERE org_id = $1)::int AS customers,
                        (SELECT count(DISTINCT product_name)
                           FROM staging.flat_sales_1nf WHERE org_id = $1)::int AS products`,
  deleteCounts: `SELECT (SELECT count(*)
                           FROM (SELECT customer_id FROM orders
                                  WHERE org_id = $1 GROUP BY customer_id
                                 HAVING count(*) = 1) c)::int AS customers,
                        (SELECT count(*)
                           FROM (SELECT product_id FROM order_items
                                  WHERE org_id = $1 GROUP BY product_id
                                 HAVING count(*) = 1) p)::int AS products`,
};

async function findAnomalies(
  db: Queryable,
  orgId: string,
): Promise<Anomalies> {
  const [multiValueResult, cityConflictResult, insertCountResult, deleteCountResult] =
    await Promise.all([
      db.query(ANOMALY_SQL.multiValue, [orgId]),
      db.query(ANOMALY_SQL.cities, [orgId]),
      db.query(ANOMALY_SQL.insertCounts, [orgId]),
      db.query(ANOMALY_SQL.deleteCounts, [orgId]),
    ]);

  const multiValue = multiValueResult.rows as Array<{ n: number }>;
  const cityConflicts = cityConflictResult.rows as unknown as Array<{
    email: string;
    cities: string[];
  }>;
  const insertCounts = insertCountResult.rows as Array<{
    customers: number;
    products: number;
  }>;
  const deleteCounts = deleteCountResult.rows as Array<{
    customers: number;
    products: number;
  }>;

  return {
    firstNormalForm: { multiValueCells: multiValue[0]?.n ?? 0 },
    update: {
      customersWithTwoCities: cityConflicts.length,
      examples: cityConflicts,
    },
    insert: {
      customersInFlat: insertCounts[0]?.customers ?? 0,
      productsInFlat: insertCounts[0]?.products ?? 0,
    },
    delete: {
      customersWithOneOrder: deleteCounts[0]?.customers ?? 0,
      productsWithOneLine: deleteCounts[0]?.products ?? 0,
    },
  };
}

export async function compareDesigns(
  db: Queryable,
  question: ComparisonQuestion,
  orgId: string,
): Promise<{ comparison: ComparisonResult; anomalies: Anomalies }> {
  const [comparison, anomalies] = await Promise.all([
    compareQuestion(db, question, orgId),
    findAnomalies(db, orgId),
  ]);
  return { comparison, anomalies };
}

export const comparisonQuestionSchema = z.enum(COMPARISON_QUESTIONS);

/**
 * Every query that reads business rows, so the data matrix can assert that
 * each one names its company. Schema metadata is excluded on purpose: it
 * reads pg_catalog and holds no rows of anyone's.
 */
export const TENANT_READ_SQL: readonly string[] = [
  ...Object.values(QUERIES).map((query) => query.sql),
  ...Object.values(NORMALIZED_COMPARISONS),
  ...Object.values(FLAT_COMPARISONS),
  ...Object.values(ANOMALY_SQL),
];
