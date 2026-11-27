import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Shell, money, structured, styles, toolText, useWidget } from "./shared";

interface Order {
  order_id: string;
  order_date: string;
  status: string;
  customer: string;
  lines: number;
  total: string;
}

interface OrdersPayload {
  count: number;
  orders: Order[];
  nextCursor: string | null;
}

function OrdersTable() {
  const { app, data, error, isConnected } = useWidget<OrdersPayload>("Orders Table");
  const [extra, setExtra] = useState<Order[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);

  // Each new tool result replaces the table and starts paging from its cursor.
  useEffect(() => {
    setExtra([]);
    setCursor(data?.nextCursor ?? null);
    setCallError(null);
  }, [data]);

  const orders = [...(data?.orders ?? []), ...extra];

  async function loadMore() {
    if (app === null || cursor === null) return;
    setBusy(true);
    setCallError(null);
    try {
      const result: CallToolResult = await app.callServerTool({
        name: "list_orders",
        arguments: { cursor, limit: 10 },
      });
      if (result.isError === true) {
        setCallError(toolText(result));
        return;
      }
      const page = structured<OrdersPayload>(result);
      if (page === null) {
        setCallError("The server returned no page data.");
        return;
      }
      setExtra((previous) => [...previous, ...page.orders]);
      setCursor(page.nextCursor);
    } catch (cause) {
      setCallError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="Orders" error={error} isConnected={isConnected}>
      {orders.length === 0 ? (
        <p style={styles.muted}>No orders match this request.</p>
      ) : (
        <table style={styles.table}>
          <caption style={{ ...styles.muted, textAlign: "left", paddingBottom: 6 }}>
            {orders.length} order(s) for your company
          </caption>
          <thead>
            <tr>
              <th scope="col" style={styles.th}>Order</th>
              <th scope="col" style={styles.th}>Date</th>
              <th scope="col" style={styles.th}>Customer</th>
              <th scope="col" style={styles.th}>Status</th>
              <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Lines</th>
              <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Total</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((order) => (
              <tr key={order.order_id}>
                <td style={styles.td}>{order.order_id}</td>
                <td style={styles.td}>{order.order_date}</td>
                <td style={styles.td}>{order.customer}</td>
                <td style={styles.td}>{order.status}</td>
                <td style={{ ...styles.td, textAlign: "right" }}>{order.lines}</td>
                <td style={{ ...styles.td, textAlign: "right" }}>{money(order.total)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center" }}>
        {cursor === null ? (
          <span style={styles.muted}>No more pages.</span>
        ) : (
          <button
            type="button"
            style={styles.button}
            onClick={loadMore}
            disabled={busy || app === null}
          >
            {busy ? "Loading…" : "Next page"}
          </button>
        )}
      </div>
      {callError !== null && <p style={styles.error}>{callError}</p>}
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<OrdersTable />);
