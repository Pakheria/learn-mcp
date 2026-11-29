import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { CallToolResult } from "@modelcontextprotocol/server";
import { Shell, money, structured, styles, toolText, useWidget } from "./shared";

/**
 * A report's progress, then its result.
 *
 * The widget is bound to `start_sales_report` and `get_report_status`, so it
 * receives whichever result the host delivered. It keeps asking the server for
 * status through the ordinary tool, which means the host's own auth context is
 * reused and the Worker re-checks the caller's company on every poll.
 */

interface StartPayload {
  reportId?: string;
  instanceId?: string;
  taskId?: string;
}

interface ReportSummary {
  year: number;
  orderCount: number;
  revenue: string;
  byMonth: Array<{ month: string; revenue: string; orders: number }>;
  byProduct: Array<{ product: string; revenue: string; units: number }>;
}

interface ReportStatus {
  reportId: string;
  year: number;
  status: string;
  currentStep: string | null;
  error: string | null;
  approvedBy: string | null;
  summary: ReportSummary | null;
}

const STEPS = [
  { key: "queued", label: "Queued" },
  { key: "running", label: "Reading the year's orders" },
  { key: "waiting_approval", label: "Waiting for approval" },
  { key: "published", label: "Published" },
];

function stepIndex(status: string): number {
  switch (status) {
    case "queued":
      return 0;
    case "running":
      return 1;
    case "waiting_approval":
      return 2;
    case "published":
      return 3;
    default:
      return 0;
  }
}

function TaskStatus() {
  const { app, data, error, isConnected } = useWidget<StartPayload>("Task Status");
  const [report, setReport] = useState<ReportStatus | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);
  const reportId = data?.reportId ?? data?.taskId ?? null;

  useEffect(() => {
    if (app === null || reportId === null) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function poll(): Promise<void> {
      const result: CallToolResult = await app!.callServerTool({
        name: "get_report_status",
        arguments: { reportId },
      });
      if (stopped) return;
      if (result.isError === true) {
        // Show the server's own message: it says which id to fix.
        setPollError(toolText(result));
        return;
      }
      const next = structured<ReportStatus>(result);
      if (next === null) return;
      setReport(next);
      if (["queued", "running", "waiting_approval"].includes(next.status)) {
        timer = setTimeout(() => {
          void poll().catch((e: unknown) =>
            setPollError(e instanceof Error ? e.message : String(e)),
          );
        }, 2000);
      }
    }

    void poll().catch((e: unknown) =>
      setPollError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      stopped = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [app, reportId]);

  const status = report?.status ?? "queued";
  const done = stepIndex(status);
  const progress = status === "published" ? 100 : Math.round((done / (STEPS.length - 1)) * 100);

  return (
    <Shell title="Sales report" error={error} isConnected={isConnected}>
      {reportId === null ? (
        <p style={styles.muted}>Waiting for the report to start…</p>
      ) : (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 10 }}>
            <div style={styles.barTrack}>
              <div style={{ ...styles.bar, width: `${progress}%` }} />
            </div>
            <span style={styles.muted}>{progress}%</span>
          </div>

          <ol style={{ margin: "0 0 12px", paddingLeft: 18 }}>
            {STEPS.map((step, index) => (
              <li
                key={step.key}
                style={{
                  ...styles.muted,
                  color:
                    index <= done
                      ? "var(--color-text-primary, light-dark(#1a1a1a, #f2f2f2))"
                      : undefined,
                }}
              >
                {step.label}
                {index === done && status !== "published" ? " (now)" : ""}
              </li>
            ))}
          </ol>

          {report?.currentStep !== null && report?.currentStep !== undefined ? (
            <p style={styles.muted}>Current step: {report.currentStep}</p>
          ) : null}

          {report?.error !== null && report?.error !== undefined ? (
            <p style={styles.error}>{report.error}</p>
          ) : null}

          {report?.summary !== null && report?.summary !== undefined ? (
            <>
              <p style={{ margin: "8px 0" }}>
                <b>{report.summary.orderCount}</b> orders in {report.year} · revenue{" "}
                <b>{money(report.summary.revenue)}</b>
              </p>
              <table style={styles.table}>
                <thead>
                  <tr>
                    <th style={styles.th}>Month</th>
                    <th style={styles.th}>Orders</th>
                    <th style={styles.th}>Revenue</th>
                  </tr>
                </thead>
                <tbody>
                  {report.summary.byMonth.map((month) => (
                    <tr key={month.month}>
                      <td style={styles.td}>{month.month}</td>
                      <td style={styles.td}>{month.orders}</td>
                      <td style={styles.td}>{money(month.revenue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          ) : null}

          {pollError !== null ? <p style={styles.error}>{pollError}</p> : null}
        </>
      )}
    </Shell>
  );
}

createRoot(document.getElementById("root")!).render(<TaskStatus />);
