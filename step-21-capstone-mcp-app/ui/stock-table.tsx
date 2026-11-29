import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Shell, money, structured, styles, toolText, useWidget } from "./shared";

/**
 * The stock table: one row per product with its derived on-hand quantity and
 * whether it is below its reorder point.
 *
 * The model opens it with `list_products` or `list_low_stock`. "Next page" and
 * "Only low stock" call the same tools again, so every row the widget shows is
 * a row the Worker re-scoped to the caller's company.
 */

interface Product {
  productId: string;
  sku: string;
  name: string;
  unit: string;
  supplier: string;
  onHand: number;
  reorderPoint: number;
  reorderQty: number;
  shortfall: number;
  unitCost: string;
  stockValue: string;
  lowStock: boolean;
}

interface StockPayload {
  products: Product[];
  nextCursor: string | null;
  lowStockOnly: boolean;
}

function StockTable() {
  const { app, data, error, isConnected } = useWidget<StockPayload>("Stock Table");
  const [extra, setExtra] = useState<Product[]>([]);
  // A fresh call replaces the table; paging only appends.
  const [override, setOverride] = useState<StockPayload | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const [lowOnly, setLowOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [callError, setCallError] = useState<string | null>(null);

  // Each new tool result replaces the table and starts paging from its cursor.
  useEffect(() => {
    setExtra([]);
    setOverride(null);
    setCursor(data?.nextCursor ?? null);
    setLowOnly(data?.lowStockOnly ?? false);
    setCallError(null);
  }, [data]);

  const base = override ?? data;
  const products = [...(base?.products ?? []), ...extra];

  async function call(
    name: "list_products" | "list_low_stock",
    next: boolean,
    low: boolean,
  ) {
    if (app === null) return;
    setBusy(true);
    setCallError(null);
    try {
      const result: CallToolResult = await app.callServerTool({
        name,
        arguments: next
          ? { cursor, limit: 10, lowStockOnly: low }
          : { limit: 10, lowStockOnly: low },
      });
      if (result.isError === true) {
        setCallError(toolText(result));
        return;
      }
      const page = structured<StockPayload>(result);
      if (page === null) {
        setCallError("The server returned no stock rows.");
        return;
      }
      if (next) {
        setExtra((previous) => [...previous, ...page.products]);
      } else {
        setOverride(page);
        setExtra([]);
      }
      setCursor(page.nextCursor);
    } catch (cause) {
      setCallError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Shell title="Stock" error={error} isConnected={isConnected}>
      {products.length === 0 ? (
        <p style={styles.muted}>No products match this request.</p>
      ) : (
        <table style={styles.table}>
          <caption style={{ ...styles.muted, textAlign: "left", paddingBottom: 6 }}>
            {products.length} product(s) for your company
          </caption>
          <thead>
            <tr>
              <th scope="col" style={styles.th}>Product</th>
              <th scope="col" style={styles.th}>Supplier</th>
              <th scope="col" style={{ ...styles.th, textAlign: "right" }}>On hand</th>
              <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Reorder at</th>
              <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Unit cost</th>
              <th scope="col" style={{ ...styles.th, textAlign: "right" }}>Stock value</th>
              <th scope="col" style={styles.th}>Status</th>
            </tr>
          </thead>
          <tbody>
            {products.map((product) => (
              <tr key={product.productId}>
                <td style={styles.td}>
                  {product.name}
                  <div style={styles.muted}>{product.sku}</div>
                </td>
                <td style={styles.td}>{product.supplier}</td>
                <td style={{ ...styles.td, textAlign: "right" }}>
                  {product.onHand} {product.unit}
                </td>
                <td style={{ ...styles.td, textAlign: "right" }}>{product.reorderPoint}</td>
                <td style={{ ...styles.td, textAlign: "right" }}>{money(product.unitCost)}</td>
                <td style={{ ...styles.td, textAlign: "right" }}>{money(product.stockValue)}</td>
                <td style={styles.td}>
                  {product.lowStock ? (
                    <span style={styles.error}>Reorder ({product.shortfall} short)</span>
                  ) : (
                    <span style={styles.muted}>In stock</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <div style={{ marginTop: 10, display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <button
          type="button"
          style={styles.button}
          onClick={() => {
            const next = !lowOnly;
            setLowOnly(next);
            setExtra([]);
            void call(next ? "list_low_stock" : "list_products", false, next);
          }}
          disabled={busy || app === null}
        >
          {lowOnly ? "Show all products" : "Only low stock"}
        </button>
        {cursor === null ? (
          <span style={styles.muted}>No more pages.</span>
        ) : (
          <button
            type="button"
            style={styles.button}
            onClick={() =>
              void call(lowOnly ? "list_low_stock" : "list_products", true, lowOnly)
            }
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
createRoot(root).render(<StockTable />);
