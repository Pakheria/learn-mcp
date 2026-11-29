import { DurableObject } from "cloudflare:workers";

export interface DraftItem {
  productId: string;
  quantity: number;
}

export interface Draft {
  customerId: string;
  orderDate: string;
  status: string;
  items: DraftItem[];
}

interface RateWindow {
  windowStart: number;
  count: number;
}

interface PlanUsage {
  period: string;
  count: number;
}

export interface PlanUsageResult {
  allowed: boolean;
  used: number;
  limit: number;
  period: string;
  resetAt: string;
}

const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * One Durable Object per signed-in user. Holds a draft order being built over
 * several tool calls and a per-user rate-limit counter. Storage is the SQLite
 * backend required on the free plan, so reads and writes for one name are
 * strongly consistent.
 */
export class UserState extends DurableObject {
  private async readDraft(): Promise<Draft | null> {
    return (await this.ctx.storage.get<Draft>("draft")) ?? null;
  }

  private async writeDraft(draft: Draft): Promise<void> {
    await this.ctx.storage.put("draft", draft);
    await this.ctx.storage.put("lastTouch", Date.now());
    // Reset the expiry timer every time the draft changes hands.
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
  }

  async getDraft(): Promise<Draft | null> {
    return this.readDraft();
  }

  async addToDraft(input: {
    customerId: string;
    productId: string;
    quantity: number;
    orderDate?: string | undefined;
    status?: string | undefined;
  }): Promise<Draft> {
    const now = new Date().toISOString().slice(0, 10);
    let draft = await this.readDraft();
    if (draft === null) {
      draft = {
        customerId: input.customerId,
        orderDate: input.orderDate ?? now,
        status: input.status ?? "draft",
        items: [],
      };
    } else if (draft.customerId !== input.customerId) {
      throw new Error(
        `Draft already belongs to customer ${draft.customerId}; clear it first.`,
      );
    }
    draft.items.push({ productId: input.productId, quantity: input.quantity });
    if (input.orderDate) draft.orderDate = input.orderDate;
    if (input.status) draft.status = input.status;
    await this.writeDraft(draft);
    return draft;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.delete("lastTouch");
    await this.ctx.storage.deleteAlarm();
  }

  /**
   * The plan usage window for this company, keyed by month. A Durable Object
   * named `org:<orgId>` handles every call for one company, so the read-modify-
   * write below runs one call at a time: parallel tool calls queue and cannot
   * race past the limit.
   */
  private async readPlanUsage(period: string): Promise<PlanUsage> {
    const stored = await this.ctx.storage.get<PlanUsage>("planUsage");
    if (stored === undefined || stored.period !== period) {
      return { period, count: 0 };
    }
    return stored;
  }

  /** Reads usage without counting the call that asks, for get_my_plan. */
  async getPlanUsage(limit: number): Promise<PlanUsageResult> {
    const now = Date.now();
    const period = new Date(now).toISOString().slice(0, 7);
    const usage = await this.readPlanUsage(period);
    return {
      allowed: usage.count < limit,
      used: usage.count,
      limit,
      period,
      resetAt: new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 1)).toISOString(),
    };
  }

  /** Counts one billable tool call, or refuses it when the month is full. */
  async consumePlanCall(limit: number): Promise<PlanUsageResult> {
    // The read, the check and the write must be one step. DO storage awaits
    // between events, so without this lock two parallel calls could both read
    // the same count and both be allowed. blockConcurrencyWhile runs the
    // callback with no other event interleaving.
    return this.ctx.blockConcurrencyWhile(async () => {
      const now = Date.now();
      const period = new Date(now).toISOString().slice(0, 7);
      const usage = await this.readPlanUsage(period);
      const resetAt = new Date(
        Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() + 1, 1),
      ).toISOString();
      if (usage.count >= limit) {
        return { allowed: false, used: usage.count, limit, period, resetAt };
      }
      usage.count += 1;
      await this.ctx.storage.put("planUsage", usage);
      return { allowed: true, used: usage.count, limit, period, resetAt };
    });
  }

  async checkRateLimit(): Promise<{ allowed: boolean; retryAfter: number }> {    const now = Date.now();
    let window = await this.ctx.storage.get<RateWindow>("rateWindow");
    if (window === null || window === undefined || now - window.windowStart >= RATE_WINDOW_MS) {
      window = { windowStart: now, count: 0 };
    }
    if (window.count >= RATE_LIMIT) {
      const retryAfter = Math.max(
        1,
        Math.ceil((window.windowStart + RATE_WINDOW_MS - now) / 1000),
      );
      await this.ctx.storage.put("rateWindow", window);
      return { allowed: false, retryAfter };
    }
    window.count += 1;
    await this.ctx.storage.put("rateWindow", window);
    return { allowed: true, retryAfter: 0 };
  }

  async alarm(): Promise<void> {
    const lastTouch = await this.ctx.storage.get<number>("lastTouch");
    if (lastTouch !== undefined && Date.now() - lastTouch >= DRAFT_TTL_MS) {
      await this.ctx.storage.delete("draft");
      await this.ctx.storage.delete("lastTouch");
    }
  }

  /**
   * Claims one threshold crossing for this user. Returns false when this user
   * already announced the same month and threshold, so an order stream from one
   * user does not emit the event on every later order. The company-wide
   * duplicate is handled by the deterministic event id in the events table.
   */
  async claimThreshold(key: string): Promise<boolean> {
    const seen = (await this.ctx.storage.get<string[]>("thresholds")) ?? [];
    if (seen.includes(key)) return false;
    seen.push(key);
    // Keep the list bounded; a year of monthly crossings is twelve entries.
    await this.ctx.storage.put("thresholds", seen.slice(-24));
    return true;
  }
}
