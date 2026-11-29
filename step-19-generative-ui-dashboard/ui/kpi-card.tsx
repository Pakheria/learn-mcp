import { createRoot } from "react-dom/client";
import { Shell, money, styles, useWidget } from "./shared";

/**
 * The KPI card: a handful of figures for one period, side by side.
 *
 * The model picks it when the user asks how the company is doing, and fills it
 * from `get_sales_kpis`. Values arrive as decimal strings from the database, so
 * the widget formats them and never recomputes them.
 */

type Format = "money" | "count" | "percent";

interface Metric {
  key: string;
  label: string;
  value: string;
  format: Format;
  deltaPct: string | null;
  hint: string;
}

interface KpiPayload {
  period: {
    label: string;
    from: string;
    to: string;
    previousFrom: string;
    previousTo: string;
  };
  metrics: Metric[];
  topProduct: { product: string; revenue: string } | null;
}

function value(metric: Metric): string {
  if (metric.format === "money") return money(metric.value);
  if (metric.format === "count") {
    const number = Number(metric.value);
    return Number.isFinite(number) ? number.toLocaleString("en-US") : metric.value;
  }
  return `${Number(metric.value).toFixed(1)}%`;
}

/** A delta is a display figure: the sign and the arrow carry the meaning. */
function delta(metric: Metric): string | null {
  if (metric.deltaPct === null) return null;
  const number = Number(metric.deltaPct);
  if (!Number.isFinite(number)) return null;
  if (number === 0) return "no change";
  return `${number > 0 ? "+" : ""}${number.toFixed(1)}% vs previous period`;
}

function KpiCard() {
  const { data, error, isConnected } = useWidget<KpiPayload>("Sales KPIs");
  const metrics = data?.metrics ?? [];

  return (
    <Shell title={data ? `Sales KPIs: ${data.period.label}` : "Sales KPIs"} error={error} isConnected={isConnected}>
      {metrics.length === 0 ? (
        <p style={styles.muted}>No figures for this period.</p>
      ) : (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
            gap: 8,
          }}
        >
          {metrics.map((metric) => {
            const change = delta(metric);
            return (
              <div
                key={metric.key}
                style={{
                  border:
                    "var(--border-width-regular, 1px) solid var(--color-border-primary, light-dark(#dddddd, #3a3a3a))",
                  borderRadius: "var(--border-radius-sm, 6px)",
                  padding: "8px 10px",
                  background:
                    "var(--color-background-secondary, light-dark(#f9f9f9, #262626))",
                }}
              >
                <div style={styles.muted}>{metric.label}</div>
                <div
                  style={{
                    fontSize: "var(--font-heading-md-size, 20px)",
                    fontWeight: 600,
                    fontVariantNumeric: "tabular-nums",
                  }}
                >
                  {value(metric)}
                </div>
                {change !== null ? (
                  <div
                    style={
                      Number(metric.deltaPct) < 0
                        ? styles.error
                        : styles.success
                    }
                  >
                    {change}
                  </div>
                ) : null}
                <div style={styles.muted}>{metric.hint}</div>
              </div>
            );
          })}
        </div>
      )}

      {data?.topProduct !== null && data?.topProduct !== undefined ? (
        <p style={{ margin: "10px 0 0" }}>
          Top product: <b>{data.topProduct.product}</b> ({money(data.topProduct.revenue)})
        </p>
      ) : null}

      {data !== null ? (
        <p style={styles.muted}>
          {data.period.from} to {data.period.to}. Cancelled orders are excluded.
        </p>
      ) : null}
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<KpiCard />);
