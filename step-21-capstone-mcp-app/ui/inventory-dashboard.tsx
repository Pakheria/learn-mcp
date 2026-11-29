import { createRoot } from "react-dom/client";
import { Shell, money, styles, useWidget } from "./shared";

/**
 * The inventory dashboard: the scorecard a stockroom manager opens first.
 *
 * The model picks it when the user asks how the stockroom is doing. Values
 * arrive as decimal strings from the database, so the widget formats them and
 * never recomputes them.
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

interface LowStockRow {
  productId: string;
  name: string;
  supplier: string;
  onHand: number;
  reorderPoint: number;
  shortfall: number;
}

interface DashboardPayload {
  period: {
    label: string;
    from: string;
    to: string;
    previousFrom: string;
    previousTo: string;
  };
  metrics: Metric[];
  topLowStock: LowStockRow[];
}

function value(metric: Metric): string {
  if (metric.format === "money") return money(metric.value);
  if (metric.format === "count") {
    const number = Number(metric.value);
    return Number.isFinite(number) ? number.toLocaleString("en-US") : metric.value;
  }
  return `${Number(metric.value).toFixed(1)}%`;
}

function delta(metric: Metric): string | null {
  if (metric.deltaPct === null) return null;
  const number = Number(metric.deltaPct);
  if (!Number.isFinite(number)) return null;
  if (number === 0) return "no change";
  return `${number > 0 ? "+" : ""}${number.toFixed(1)}% vs previous period`;
}

function InventoryDashboard() {
  const { data, error, isConnected } = useWidget<DashboardPayload>("Inventory KPIs");
  const metrics = data?.metrics ?? [];
  const lowStock = data?.topLowStock ?? [];

  return (
    <Shell
      title={data ? `Inventory: ${data.period.label}` : "Inventory"}
      error={error}
      isConnected={isConnected}
    >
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
                    style={Number(metric.deltaPct) < 0 ? styles.error : styles.success}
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

      {lowStock.length > 0 && (
        <div style={{ marginTop: 12 }}>
          <h3 style={{ ...styles.heading, fontSize: "var(--font-heading-sm-size, 14px)" }}>
            Biggest shortfalls
          </h3>
          <table style={styles.table}>
            <thead>
              <tr>
                <th scope="col" style={styles.th}>Product</th>
                <th scope="col" style={styles.th}>Supplier</th>
                <th scope="col" style={{ ...styles.th, textAlign: "right" }}>On hand</th>
                <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Reorder at</th>
                <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Short</th>
              </tr>
            </thead>
            <tbody>
              {lowStock.map((row) => (
                <tr key={row.productId}>
                  <td style={styles.td}>{row.name}</td>
                  <td style={styles.td}>{row.supplier}</td>
                  <td style={{ ...styles.td, textAlign: "right" }}>{row.onHand}</td>
                  <td style={{ ...styles.td, textAlign: "right" }}>{row.reorderPoint}</td>
                  <td style={{ ...styles.td, textAlign: "right" }}>{row.shortfall}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {data !== null ? (
        <p style={styles.muted}>
          {data.period.from} to {data.period.to}. Stock value is at catalog cost.
        </p>
      ) : null}
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<InventoryDashboard />);
