import { tracing } from "cloudflare:workers";
import type { TenantContext } from "./tenant";

/** One span attribute. Values are identifiers and counts, never payloads. */
type Attributes = Record<string, string | number | boolean | undefined>;

/**
 * The trace id of the request in flight, for the log line to carry.
 *
 * Logs and traces live in different dashboards, and the trace id is the only
 * join between them. Cloudflare opens a root span for every request, so this
 * is set even when the code has not opened a span of its own.
 */
export function currentTraceId(): string | undefined {
  return tracing.getActiveSpan()?.spanContext().traceId;
}

/**
 * Runs one piece of work inside a named span.
 *
 * The span is a child of the request's root span, so the runtime's own spans
 * (fetch, KV, D1, Hyperdrive, Queue) nest under it. A failure marks the span
 * `error` and records the exception's name and message; never its arguments,
 * result or a row value, for the same reason the audit line leaves them out.
 */
export function runSpan<T>(
  name: string,
  attributes: Attributes,
  work: () => Promise<T>,
): Promise<T> {
  return tracing.enterSpan(name, async (span) => {
    span.setAttributes(attributes);
    try {
      const result = await work();
      span.setStatus({ code: "ok" });
      return result;
    } catch (error) {
      span.setStatus({
        code: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      span.recordException(
        error instanceof Error
          ? { name: error.name, message: error.message }
          : { name: "Error", message: String(error) },
      );
      throw error;
    }
  });
}

/**
 * One tool call. The attributes say who, for which company and which tool; the
 * span covers every database, queue and workflow span the handler opens.
 */
export function toolSpan<T>(
  caller: Pick<TenantContext, "orgId" | "userId">,
  tool: string,
  work: () => Promise<T>,
): Promise<T> {
  return runSpan(
    "mcp.tools/call",
    { "mcp.tool.name": tool, "tenant.org_id": caller.orgId, "user.id": caller.userId },
    work,
  );
}
