import { createRoot } from "react-dom/client";
import { Shell, styles, useWidget } from "./shared";

/**
 * The plan card: the company's plan and this month's usage, filled by
 * `get_my_plan`. It never holds a checkout form or card fields. An upgrade is a
 * link out to Stripe, or the `upgrade_plan` tool, so payment stays outside the
 * chat.
 */

interface PlanPayload {
  plan: {
    id: string;
    name: string;
    used: number;
    limit: number;
    period: string;
    resetAt: string;
    reports: boolean;
    priceUsd: number;
  };
  upgrade: Array<{
    plan: string;
    name: string;
    monthlyCalls: number;
    priceUsd: number;
  }>;
  upgradeUrl: string | null;
  note: string;
}

function PlanCard() {
  const { data, error, isConnected } = useWidget<PlanPayload>("Company Plan");
  const plan = data?.plan ?? null;
  const used = plan?.used ?? 0;
  const limit = plan?.limit ?? 1;
  const percent = Math.min(100, Math.round((used / Math.max(1, limit)) * 100));

  return (
    <Shell title={plan ? `Plan: ${plan.name}` : "Company plan"} error={error} isConnected={isConnected}>
      {plan === null ? (
        <p style={styles.muted}>Waiting for the plan…</p>
      ) : (
        <>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <div style={styles.barTrack}>
              <div style={{ ...styles.bar, width: `${percent}%` }} />
            </div>
            <span style={{ fontVariantNumeric: "tabular-nums" }}>
              {used.toLocaleString("en-US")} / {limit.toLocaleString("en-US")}
            </span>
          </div>
          <p style={styles.muted}>
            {percent}% of this month's call allowance used. Usage resets on{" "}
            {plan.resetAt.slice(0, 10)}. Durable sales reports:{" "}
            {plan.reports ? "included" : "not included"}.
          </p>
          {data?.upgradeUrl ? (
            <p>
              <a href={data.upgradeUrl} target="_blank" rel="noreferrer">
                Upgrade on Stripe
              </a>
            </p>
          ) : null}
          {(data?.upgrade ?? []).length > 0 ? (
            <p style={styles.muted}>
              Higher plans:{" "}
              {(data?.upgrade ?? [])
                .map(
                  (option) =>
                    `${option.name} (${option.monthlyCalls.toLocaleString("en-US")} calls, $${option.priceUsd}/month)`,
                )
                .join(", ")}
              .
            </p>
          ) : null}
          <p style={styles.muted}>{data?.note ?? ""}</p>
        </>
      )}
    </Shell>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("Widget root element is missing");
createRoot(root).render(<PlanCard />);
