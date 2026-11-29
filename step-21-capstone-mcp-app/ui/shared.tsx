import type { CallToolResult } from "@modelcontextprotocol/server";
import { useApp, useHostStyles } from "@modelcontextprotocol/ext-apps/react";
import { useState, type CSSProperties, type ReactNode } from "react";

/**
 * One hook for every widget: connect to the host, apply its theme, and keep the
 * tool result that the host delivered.
 *
 * Nothing here touches the network. The widget only ever talks to the host, so
 * the host decides which server tool a call reaches and the Worker re-checks
 * the caller's company on every one of those calls.
 */
export function useWidget<T>(name: string): {
  app: ReturnType<typeof useApp>["app"];
  data: T | null;
  error: Error | null;
  isConnected: boolean;
} {
  const [data, setData] = useState<T | null>(null);
  const { app, isConnected, error } = useApp({
    appInfo: { name, version: "0.1.0" },
    capabilities: {},
    onAppCreated: (created) => {
      created.ontoolresult = (result) => {
        if (result.structuredContent !== undefined) {
          setData(result.structuredContent as T);
        }
      };
    },
  });
  // Host CSS variables, fonts and color-scheme, so the widget matches Claude
  // or ChatGPT instead of imposing its own look.
  useHostStyles(app, app?.getHostContext());
  return { app, data, error, isConnected };
}

/** The text a tool returned, for showing its error message unchanged. */
export function toolText(result: CallToolResult): string {
  return result.content
    .filter((item) => item.type === "text")
    .map((item) => (item.type === "text" ? item.text : ""))
    .join("\n");
}

/** A tool result's structured data, or null when the tool returned an error. */
export function structured<T>(result: CallToolResult): T | null {
  if (result.isError === true) return null;
  return (result.structuredContent as T | undefined) ?? null;
}

/** "1234.5" -> "1,234.50": the database sends decimal strings. */
export function money(value: string | number | null | undefined): string {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number)) return String(value ?? "");
  return number.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export const styles: Record<string, CSSProperties> = {
  page: {
    fontFamily: "var(--font-sans, system-ui, sans-serif)",
    color: "var(--color-text-primary, light-dark(#1a1a1a, #f2f2f2))",
    background: "var(--color-background-primary, light-dark(#ffffff, #1e1e1e))",
    fontSize: "var(--font-text-md-size, 14px)",
    lineHeight: 1.45,
    padding: 12,
    boxSizing: "border-box",
  },
  heading: {
    margin: "0 0 10px",
    fontSize: "var(--font-heading-sm-size, 15px)",
    fontWeight: 600,
    color: "var(--color-text-primary, light-dark(#1a1a1a, #f2f2f2))",
  },
  muted: {
    color: "var(--color-text-secondary, light-dark(#5a5a5a, #a8a8a8))",
    fontSize: "var(--font-text-sm-size, 13px)",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontVariantNumeric: "tabular-nums",
  },
  th: {
    textAlign: "left",
    padding: "6px 8px",
    borderBottom:
      "var(--border-width-regular, 1px) solid var(--color-border-primary, light-dark(#dddddd, #3a3a3a))",
    fontSize: "var(--font-text-sm-size, 13px)",
    fontWeight: 600,
    color: "var(--color-text-secondary, light-dark(#5a5a5a, #a8a8a8))",
    whiteSpace: "nowrap",
  },
  td: {
    padding: "6px 8px",
    borderBottom:
      "var(--border-width-regular, 1px) solid var(--color-border-secondary, light-dark(#ececec, #2f2f2f))",
    verticalAlign: "top",
  },
  button: {
    font: "inherit",
    fontSize: "var(--font-text-sm-size, 13px)",
    padding: "6px 12px",
    borderRadius: "var(--border-radius-sm, 6px)",
    border:
      "var(--border-width-regular, 1px) solid var(--color-border-primary, light-dark(#cccccc, #4a4a4a))",
    background: "var(--color-background-secondary, light-dark(#f4f4f4, #2a2a2a))",
    color: "var(--color-text-primary, light-dark(#1a1a1a, #f2f2f2))",
    cursor: "pointer",
  },
  input: {
    font: "inherit",
    fontSize: "var(--font-text-sm-size, 13px)",
    padding: "6px 8px",
    borderRadius: "var(--border-radius-sm, 6px)",
    border:
      "var(--border-width-regular, 1px) solid var(--color-border-primary, light-dark(#cccccc, #4a4a4a))",
    background: "var(--color-background-primary, light-dark(#ffffff, #1e1e1e))",
    color: "var(--color-text-primary, light-dark(#1a1a1a, #f2f2f2))",
  },
  error: {
    color: "var(--color-text-danger, light-dark(#b3261e, #ffb4ab))",
    fontSize: "var(--font-text-sm-size, 13px)",
    marginTop: 8,
  },
  success: {
    color: "var(--color-text-success, light-dark(#146c2e, #7ee2a8))",
    fontSize: "var(--font-text-sm-size, 13px)",
    marginTop: 8,
  },
  bar: {
    background: "var(--color-background-info, light-dark(#3b6fd4, #8ab4f8))",
    borderRadius: "var(--border-radius-xs, 3px)",
    height: 12,
    minWidth: 2,
  },
  barTrack: {
    background: "var(--color-background-tertiary, light-dark(#eeeeee, #333333))",
    borderRadius: "var(--border-radius-xs, 3px)",
    height: 12,
    flex: 1,
  },
};

/** Status shell shared by all three widgets: connecting, failed, ready. */
export function Shell(props: {
  title: string;
  error: Error | null;
  isConnected: boolean;
  children: ReactNode;
}): ReactNode {
  if (props.error) {
    return (
      <div style={styles.page}>
        <p style={styles.error}>
          This screen could not connect to the chat app: {props.error.message}
        </p>
      </div>
    );
  }
  return (
    <div style={styles.page}>
      <h2 style={styles.heading}>{props.title}</h2>
      {props.isConnected ? (
        props.children
      ) : (
        <p style={styles.muted}>Connecting…</p>
      )}
    </div>
  );
}
