import { createRoot } from "react-dom/client";
import { Shell, money, styles, useWidget } from "./shared";

type SummaryRow = Record<string, string | number | null>;

interface SummaryPayload {
  groupBy: "month" | "product" | "customer";
  count: number;
  rows: SummaryRow[];
}

function label(row: SummaryRow): string {
  return String(row.month ?? row.product ?? row.customer ?? "?");
}

function SalesChart() {
  const { data, error, isConnected } = useWidget<SummaryPayload>("Sales Chart");

  const rows = (data?.rows ?? []).map((row) => ({
    label: label(row),
    detail:
      data?.groupBy === "month"
        ? `${row.orders ?? 0} orders`
        : `${row.orders ?? 0} orders, ${row.units ?? 0} units`,
    revenue: Number(row.revenue ?? 0),
  }));
  const max = Math.max(...rows.map((row) => row.revenue), 0);

  return (
    <Shell title="Sales by revenue" error={error} isConnected={isConnected}>
      {rows.length === 0 ? (
        <p style={styles.muted}>No sales match this request.</p>
      ) : (
        <div
          role="img"
          aria-label={`Revenue by ${data?.groupBy ?? "group"}, ${rows.length} rows, largest ${money(max)}`}
        >
          {rows.map((row) => (
            <div
              key={row.label}
              style={{
                display: "grid",
                gridTemplateColumns: "minmax(90px, 30%) 1fr auto",
                gap: 8,
                alignItems: "center",
                marginBottom: 8,
              }}
            >
              <span
                style={{ ...styles.muted, overflow: "hidden", textOverflow: "ellipsis" }}
                title={row.label}
              >
                {row.label}
              </span>
              <span style={{ display: "flex", flexDirection: "column", gap: 2 }}>
                <span style={styles.barTrack}>
                  <span
                    style={{
                      ...styles.bar,
                      display: "block",
                      width: max > 0 ? `${Math.max((row.revenue / max) * 100, 1)}%` : "0%",
                    }}
                  />
                </span>
                <span style={styles.muted}>{row.detail}</span>
              </span>
              <span style={{ fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap" }}>
                {money(row.revenue)}
              </span>
            </div>
          ))}
        </div>
      )}
      <p style={styles.muted}>
        Grouped by {data?.groupBy ?? "month"}. Cancelled orders are excluded.
      </p>
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<SalesChart />);
