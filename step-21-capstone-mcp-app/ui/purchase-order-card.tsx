import { useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Shell, money, structured, styles, toolText, useWidget } from "./shared";

/**
 * The purchase-order card: one order (or a list) with its supplier, status and
 * lines.
 *
 * `get_purchase_order` opens it for one order and `list_purchase_orders` opens
 * it for a page. A submitted order has a Receive button that calls
 * `receive_purchase_order`; the Worker records the stock movements and the card
 * refreshes with the server's answer.
 */

interface OrderItem {
  lineNo: number;
  productId: string;
  sku: string;
  name: string;
  quantity: number;
  unitCost: string;
  lineTotal: string;
}

interface OrderCard {
  purchaseOrderId: string;
  status: string;
  supplier: string;
  orderedAt: string;
  expectedAt: string | null;
  receivedAt?: string | null;
  total: string;
  lines: number;
  units: number;
  items?: OrderItem[];
}

interface OrderPayload {
  orders: OrderCard[];
}

function PurchaseOrderCard() {
  const { app, data, error, isConnected } = useWidget<OrderPayload>("Purchase Order");
  const [overrides, setOverrides] = useState<Record<string, OrderCard>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [callError, setCallError] = useState<string | null>(null);

  const orders = (data?.orders ?? []).map(
    (order) => overrides[order.purchaseOrderId] ?? order,
  );

  async function receive(purchaseOrderId: string) {
    if (app === null) return;
    setBusy(purchaseOrderId);
    setCallError(null);
    try {
      const received: CallToolResult = await app.callServerTool({
        name: "receive_purchase_order",
        arguments: { purchaseOrderId },
      });
      if (received.isError === true) {
        setCallError(toolText(received));
        return;
      }
      const refreshed: CallToolResult = await app.callServerTool({
        name: "get_purchase_order",
        arguments: { purchaseOrderId },
      });
      if (refreshed.isError === true) {
        setCallError(toolText(refreshed));
        return;
      }
      const order = structured<OrderCard>(refreshed);
      if (order === null) {
        setCallError("The server returned no order data.");
        return;
      }
      setOverrides((current) => ({ ...current, [purchaseOrderId]: order }));
    } catch (cause) {
      setCallError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Shell title="Purchase orders" error={error} isConnected={isConnected}>
      {orders.length === 0 ? (
        <p style={styles.muted}>No purchase orders match this request.</p>
      ) : (
        orders.map((order) => (
          <section
            key={order.purchaseOrderId}
            style={{
              border:
                "var(--border-width-regular, 1px) solid var(--color-border-primary, light-dark(#dddddd, #3a3a3a))",
              borderRadius: "var(--border-radius-sm, 6px)",
              padding: 10,
              marginBottom: 10,
            }}
          >
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
              <b>{order.purchaseOrderId}</b>
              <span style={styles.muted}>{order.supplier}</span>
              <span style={{ flex: 1 }} />
              <span style={styles.muted}>{order.status}</span>
            </div>
            <div style={styles.muted}>
              Ordered {order.orderedAt}
              {order.expectedAt === null ? "" : ` · expected ${order.expectedAt}`}
              {order.receivedAt == null ? "" : ` · received ${order.receivedAt}`}
              {` · ${order.lines} line(s), ${order.units} unit(s), ${money(order.total)}`}
            </div>

            {(order.items ?? []).length > 0 && (
              <table style={{ ...styles.table, marginTop: 8 }}>
                <thead>
                  <tr>
                    <th scope="col" style={styles.th}>Product</th>
                    <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Qty</th>
                    <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Unit cost</th>
                    <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Line total</th>
                  </tr>
                </thead>
                <tbody>
                  {(order.items ?? []).map((item) => (
                    <tr key={item.lineNo}>
                      <td style={styles.td}>
                        {item.name}
                        <div style={styles.muted}>{item.sku}</div>
                      </td>
                      <td style={{ ...styles.td, textAlign: "right" }}>{item.quantity}</td>
                      <td style={{ ...styles.td, textAlign: "right" }}>{money(item.unitCost)}</td>
                      <td style={{ ...styles.td, textAlign: "right" }}>{money(item.lineTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {order.status === "submitted" && (
              <div style={{ marginTop: 8 }}>
                <button
                  type="button"
                  style={styles.button}
                  onClick={() => void receive(order.purchaseOrderId)}
                  disabled={busy !== null || app === null}
                >
                  {busy === order.purchaseOrderId ? "Receiving…" : "Receive delivery"}
                </button>
              </div>
            )}
          </section>
        ))
      )}
      {callError !== null && <p style={styles.error}>{callError}</p>}
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<PurchaseOrderCard />);
