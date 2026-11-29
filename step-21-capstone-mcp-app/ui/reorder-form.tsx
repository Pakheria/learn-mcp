import { useMemo, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Shell, money, structured, styles, toolText, useWidget } from "./shared";

/**
 * The reorder form: pick a supplier, adjust the suggested quantities and submit
 * one purchase order.
 *
 * The server sends ids, names and costs; the form sends ids and quantities back
 * to `create_purchase_order`, which re-reads the cost from the catalog inside
 * the caller's company. A stale or tampered form can never set a price.
 */

interface Supplier {
  supplierId: string;
  name: string;
  leadTimeDays: number;
  paymentTerms: string;
}

interface Product {
  productId: string;
  sku: string;
  name: string;
  supplierId: string;
  unitCost: string;
  onHand: number;
  reorderPoint: number;
  suggestedQty: number;
}

interface FormPayload {
  today: string;
  defaultExpectedAt: string;
  suppliers: Supplier[];
  products: Product[];
}

interface CreatedOrder {
  purchaseOrderId: string;
  total: string;
  items: Array<{ productId: string; quantity: number; unitCost: string }>;
}

interface Line {
  productId: string;
  quantity: number;
}

function ReorderForm() {
  const { app, data, error, isConnected } = useWidget<FormPayload>("Reorder Form");
  const [supplierId, setSupplierId] = useState("");
  const [expectedAt, setExpectedAt] = useState("");
  const [notes, setNotes] = useState("");
  const [lines, setLines] = useState<Line[]>([]);
  const [busy, setBusy] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);
  const [created, setCreated] = useState<CreatedOrder | null>(null);

  const products = useMemo(() => data?.products ?? [], [data]);
  const costs = useMemo(
    () => new Map(products.map((product) => [product.productId, product])),
    [products],
  );
  const date = expectedAt === "" ? (data?.defaultExpectedAt ?? "") : expectedAt;
  const filled = lines.filter((line) => line.productId !== "");
  const total = filled.reduce(
    (sum, line) => sum + Number(costs.get(line.productId)?.unitCost ?? 0) * line.quantity,
    0,
  );

  function chooseSupplier(nextSupplierId: string) {
    setSupplierId(nextSupplierId);
    setCreated(null);
    // Start from the server's suggestion for this supplier, never from an
    // empty line the user has to fill in by hand.
    setLines(
      products
        .filter((product) => product.supplierId === nextSupplierId)
        .map((product) => ({
          productId: product.productId,
          quantity: Math.max(1, product.suggestedQty),
        })),
    );
  }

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
        name: "create_purchase_order",
        arguments: {
          supplierId,
          expectedAt: date,
          notes: notes === "" ? undefined : notes,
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
    } catch (cause) {
      setCallError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const ready =
    supplierId !== "" && date !== "" && filled.length > 0 && app !== null && !busy;

  return (
    <Shell title="New purchase order" error={error} isConnected={isConnected}>
      <label style={{ display: "block", marginBottom: 8 }}>
        <span style={styles.muted}>Supplier</span>
        <select
          style={{ ...styles.input, width: "100%", marginTop: 4 }}
          value={supplierId}
          onChange={(event) => chooseSupplier(event.target.value)}
        >
          <option value="">Choose a supplier</option>
          {(data?.suppliers ?? []).map((supplier) => (
            <option key={supplier.supplierId} value={supplier.supplierId}>
              {supplier.name} ({supplier.leadTimeDays} day lead time, {supplier.paymentTerms})
            </option>
          ))}
        </select>
      </label>

      <div style={{ display: "flex", gap: 8, marginBottom: 8 }}>
        <label style={{ flex: 1 }}>
          <span style={styles.muted}>Expected</span>
          <input
            type="date"
            style={{ ...styles.input, width: "100%", marginTop: 4 }}
            value={date}
            onChange={(event) => setExpectedAt(event.target.value)}
          />
        </label>
        <label style={{ flex: 2 }}>
          <span style={styles.muted}>Notes</span>
          <input
            style={{ ...styles.input, width: "100%", marginTop: 4 }}
            value={notes}
            maxLength={500}
            onChange={(event) => setNotes(event.target.value)}
          />
        </label>
      </div>

      {supplierId === "" ? (
        <p style={styles.muted}>Choose a supplier to see the products it supplies.</p>
      ) : lines.length === 0 ? (
        <p style={styles.muted}>This supplier has no active products.</p>
      ) : (
        lines.map((line, index) => {
          const product = costs.get(line.productId);
          return (
            <div key={line.productId} style={{ display: "flex", gap: 8, marginBottom: 6, alignItems: "center" }}>
              <span style={{ flex: 1 }}>
                {product?.name ?? line.productId}
                <div style={styles.muted}>
                  {product?.onHand} on hand, reorder at {product?.reorderPoint}
                </div>
              </span>
              <input
                aria-label={`Quantity for ${product?.name ?? line.productId}`}
                type="number"
                min={1}
                max={100000}
                style={{ ...styles.input, width: 96 }}
                value={line.quantity}
                onChange={(event) =>
                  setLine(index, {
                    quantity: Math.max(1, Math.min(100000, Number(event.target.value) || 1)),
                  })
                }
              />
              <span style={{ width: 96, textAlign: "right", fontVariantNumeric: "tabular-nums" }}>
                {money(Number(product?.unitCost ?? 0) * line.quantity)}
              </span>
            </div>
          );
        })
      )}

      <div style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 10 }}>
        <span style={styles.muted}>Costs are re-read from the catalog when you submit.</span>
        <span style={{ flex: 1 }} />
        <span style={{ fontVariantNumeric: "tabular-nums" }}>Total {money(total)}</span>
        <button type="button" style={styles.button} onClick={submit} disabled={!ready}>
          {busy ? "Submitting…" : "Submit order"}
        </button>
      </div>

      {created !== null && (
        <p style={styles.success}>
          Submitted {created.purchaseOrderId}: {created.items.length} line(s), total{" "}
          {money(created.total)}.
        </p>
      )}
      {callError !== null && <p style={styles.error}>{callError}</p>}
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<ReorderForm />);
