import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Shell, money, structured, styles, toolText, useWidget } from "./shared";

interface Customer {
  customerId: string;
  name: string;
  city: string;
}

interface Product {
  productId: string;
  name: string;
  price: string;
  category: string;
}

interface FormPayload {
  today: string;
  customers: Customer[];
  products: Product[];
}

interface CreatedOrder {
  orderId: string;
  total: string;
  lines: Array<{ productId: string; quantity: number; unitPrice: string }>;
}

interface Line {
  productId: string;
  quantity: number;
}

function OrderForm() {
  const { app, data, error, isConnected } = useWidget<FormPayload>("Order Form");
  const [customerId, setCustomerId] = useState("");
  const [orderDate, setOrderDate] = useState("");
  const [status, setStatus] = useState("pending");
  const [lines, setLines] = useState<Line[]>([{ productId: "", quantity: 1 }]);
  const [busy, setBusy] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedOrder | null>(null);

  const prices = useMemo(
    () => new Map((data?.products ?? []).map((product) => [product.productId, product])),
    [data],
  );
  const date = orderDate === "" ? (data?.today ?? "") : orderDate;

  const filled = lines.filter((line) => line.productId !== "");
  const total = filled.reduce(
    (sum, line) => sum + Number(prices.get(line.productId)?.price ?? 0) * line.quantity,
    0,
  );

  function setLine(index: number, change: Partial<Line>) {
    setLines((current) =>
      current.map((line, position) =>
        position === index ? { ...line, ...change } : line,
      ),
    );
  }

  async function submit() {
    if (app === null) return;
    setBusy(true);
    setCallError(null);
    setCreated(null);
    try {
      const result: CallToolResult = await app.callServerTool({
        name: "create_order",
        arguments: {
          customerId,
          orderDate: date,
          status,
          items: filled.map((line) => ({
            productId: line.productId,
            quantity: line.quantity,
          })),
        },
      });
      if (result.isError === true) {
        // Show the server's own message: it says which id to fix.
        setCallError(toolText(result));
        return;
      }
      const order = structured<CreatedOrder>(result);
      if (order === null) {
        setCallError("The server returned no order data.");
        return;
      }
      setCreated(order);
      setLines([{ productId: "", quantity: 1 }]);
    } catch (cause) {
      setCallError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const ready =
    customerId !== "" && date !== "" && filled.length > 0 && app !== null && !busy;

  return (
    <Shell title="New order" error={error} isConnected={isConnected}>
      <label style={{ display: "block", marginBottom: 8 }}>
        <span style={styles.muted}>Customer</span>
        <select
          style={{ ...styles.input, width: "100%", marginTop: 4 }}
          value={customerId}
          onChange={(event) => setCustomerId(event.target.value)}
        >
          <option value="">Choose a customer</option>
          {(data?.customers ?? []).map((customer) => (
            <option key={customer.customerId} value={customer.customerId}>
              {customer.name} ({customer.city})
            </option>
          ))}
        </select>
      </label>

      <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
        <label style={{ flex: 1 }}>
          <span style={styles.muted}>Date</span>
          <input
            type="date"
            style={{ ...styles.input, width: "100%", marginTop: 4 }}
            value={date}
            onChange={(event) => setOrderDate(event.target.value)}
          />
        </label>
        <label style={{ flex: 1 }}>
          <span style={styles.muted}>Status</span>
          <select
            style={{ ...styles.input, width: "100%", marginTop: 4 }}
            value={status}
            onChange={(event) => setStatus(event.target.value)}
          >
            <option value="pending">pending</option>
            <option value="shipped">shipped</option>
            <option value="delivered">delivered</option>
          </select>
        </label>
      </div>

      {(data?.products ?? []).length === 0 && (
        <p style={styles.muted}>This company has no products to order.</p>
      )}

      {lines.map((line, index) => (
        <div key={index} style={{ display: "flex", gap: 8, marginBottom: 6 }}>
          <select
            aria-label={`Product ${index + 1}`}
            style={{ ...styles.input, flex: 1 }}
            value={line.productId}
            onChange={(event) => setLine(index, { productId: event.target.value })}
          >
            <option value="">Choose a product</option>
            {(data?.products ?? []).map((product) => (
              <option key={product.productId} value={product.productId}>
                {product.name} — {money(product.price)}
              </option>
            ))}
          </select>
          <input
            aria-label={`Quantity ${index + 1}`}
            type="number"
            min={1}
            max={10000}
            style={{ ...styles.input, width: 80 }}
            value={line.quantity}
            onChange={(event) =>
              setLine(index, {
                quantity: Math.max(1, Math.min(10000, Number(event.target.value) || 1)),
              })
            }
          />
          {lines.length > 1 && (
            <button
              type="button"
              style={styles.button}
              aria-label={`Remove line ${index + 1}`}
              onClick={() =>
                setLines((current) => current.filter((_, position) => position !== index))
              }
            >
              ×
            </button>
          )}
        </div>
      ))}

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
        <button
          type="button"
          style={styles.button}
          onClick={() => setLines((current) => [...current, { productId: "", quantity: 1 }])}
        >
          Add line
        </button>
        <span style={{ flex: 1 }} />
        <span style={{ fontVariantNumeric: "tabular-nums" }}>Total {money(total)}</span>
        <button type="button" style={styles.button} onClick={submit} disabled={!ready}>
          {busy ? "Saving…" : "Create order"}
        </button>
      </div>

      {created !== null && (
        <p style={styles.success}>
          Created {created.orderId}: {created.lines.length} line(s), total {money(created.total)}.
        </p>
      )}
      {callError !== null && <p style={styles.error}>{callError}</p>}
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<OrderForm />);
