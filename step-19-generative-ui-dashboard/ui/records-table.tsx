import { createRoot } from "react-dom/client";
import { Shell, money, styles, useWidget } from "./shared";

/**
 * One table widget for everything the server holds outside Neon.
 *
 * `view_draft`, `get_import_status` and `list_recent_events` all return the
 * same `view` payload: a title, a column spec and rows. The tool decides which
 * rows matter; the widget only formats them, so no table text ever becomes
 * markup and the model never has to build a layout by hand.
 */

type Format = "text" | "count" | "money";

interface Column {
  key: string;
  label: string;
  format: Format;
}

interface RecordsPayload {
  view: {
    title: string;
    columns: Column[];
    rows: Array<Record<string, string | number | null>>;
    note: string;
  };
}

function cell(value: string | number | null, format: Format): string {
  if (value === null) return "—";
  if (format === "money") return money(value);
  if (format === "count") {
    const number = Number(value);
    return Number.isFinite(number) ? number.toLocaleString("en-US") : String(value);
  }
  return String(value);
}

function RecordsTable() {
  const { data, error, isConnected } = useWidget<RecordsPayload>("Records Table");
  const view = data?.view ?? null;

  return (
    <Shell title={view?.title ?? "Records"} error={error} isConnected={isConnected}>
      {view === null ? (
        <p style={styles.muted}>Waiting for records…</p>
      ) : (
        <>
          {view.rows.length === 0 ? (
            <p style={styles.muted}>Nothing to show yet.</p>
          ) : (
            <table style={styles.table}>
              <thead>
                <tr>
                  {view.columns.map((column) => (
                    <th key={column.key} style={styles.th}>
                      {column.label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {view.rows.map((row, index) => (
                  <tr key={String(row.id ?? row.orderId ?? index)}>
                    {view.columns.map((column) => (
                      <td key={column.key} style={styles.td}>
                        {cell(row[column.key] ?? null, column.format)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p style={styles.muted}>{view.note}</p>
        </>
      )}
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<RecordsTable />);
