import { describe, expect, it } from "vitest";
import { tenantKey, tenantObjectName, type TenantEnvelope } from "../src/tenant";

/**
 * The tenant-scoped helpers are plain functions, so they are tested directly.
 * Later steps reuse them for KV keys, Durable Object names and the tenant
 * envelope, so a broken prefix here would leak in several places at once.
 */

describe("tenantKey", () => {
  it("starts every key with the company", () => {
    expect(tenantKey({ orgId: "org_a" }, "settings")).toBe("org:org_a:settings");
    expect(tenantKey({ orgId: "org_a" }, "order", 42)).toBe("org:org_a:order:42");
  });

  it("never lets two companies produce the same key", () => {
    const a = tenantKey({ orgId: "org_a" }, "settings");
    const b = tenantKey({ orgId: "org_b" }, "settings");
    expect(a).not.toBe(b);
    expect(a.startsWith("org:org_a:")).toBe(true);
    expect(b.startsWith("org:org_b:")).toBe(true);
  });

  it("rejects an empty or ambiguous key", () => {
    expect(() => tenantKey({ orgId: "org_a" })).toThrow(/at least one part/);
    expect(() => tenantKey({ orgId: "" }, "settings")).toThrow(/orgId/);
    // A colon would forge another segment, and a slash or space would make the
    // key ambiguous; both are rejected rather than silently encoded.
    expect(() => tenantKey({ orgId: "org_a" }, "settings:x")).toThrow(
      /key part/,
    );
    expect(() => tenantKey({ orgId: "org_a:b" }, "settings")).toThrow(/orgId/);
    expect(() => tenantKey({ orgId: "org_a" }, "a", "")).toThrow(/key part/);
  });
});

describe("tenantObjectName", () => {
  it("names per-user state with the company and the user", () => {
    expect(tenantObjectName({ orgId: "org_a", userId: "user_1" })).toBe(
      "org:org_a:user:user_1",
    );
  });

  it("names company-wide state with the company alone", () => {
    expect(tenantObjectName({ orgId: "org_a" })).toBe("org:org_a");
    expect(tenantObjectName({ orgId: "org_a", userId: null })).toBe("org:org_a");
  });

  it("rejects ids that would break the name", () => {
    expect(() => tenantObjectName({ orgId: "" })).toThrow(/orgId/);
    expect(() => tenantObjectName({ orgId: "org_a", userId: "u:1" })).toThrow(
      /userId/,
    );
  });
});

describe("TenantEnvelope", () => {
  it("carries the company, user and request for later background work", () => {
    const envelope: TenantEnvelope = {
      orgId: "org_a",
      userId: "user_1",
      requestId: "req-1",
    };
    // The name is shared by queue messages, Workflow params, tasks and events.
    expect(Object.keys(envelope).sort()).toEqual([
      "orgId",
      "requestId",
      "userId",
    ]);
  });
});
