import { DurableObject } from "cloudflare:workers";

export interface ReorderDraftItem {
  productId: string;
  quantity: number;
}

export interface ReorderDraft {
  supplierId: string;
  expectedAt: string | null;
  notes: string | null;
  items: ReorderDraftItem[];
}

interface RateWindow {
  windowStart: number;
  count: number;
}

const RATE_LIMIT = 20;
const RATE_WINDOW_MS = 60_000;
const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * One Durable Object per signed-in user. Holds a purchase-order draft being
 * built over several messages and a per-user write-rate counter. Storage is
 * the SQLite backend, so reads and writes for one name are strongly consistent
 * and two messages in the same chat cannot race each other.
 *
 * The name comes from the verified company and user (`org:<orgId>:user:<id>`),
 * never from tool input, so one user's draft is unreachable from another's.
 */
export class ReorderState extends DurableObject {
  private async readDraft(): Promise<ReorderDraft | null> {
    return (await this.ctx.storage.get<ReorderDraft>("draft")) ?? null;
  }

  private async writeDraft(draft: ReorderDraft): Promise<void> {
    await this.ctx.storage.put("draft", draft);
    await this.ctx.storage.put("lastTouch", Date.now());
    // Reset the expiry timer every time the draft changes.
    await this.ctx.storage.setAlarm(Date.now() + DRAFT_TTL_MS);
  }

  async getDraft(): Promise<ReorderDraft | null> {
    return this.readDraft();
  }

  /**
   * Adds one product to the draft, or raises its quantity when it is already
   * there. A draft belongs to one supplier: mixing suppliers in a single order
   * is a purchasing mistake, so the second supplier is refused with a message
   * that says how to start over.
   */
  async addItem(input: {
    supplierId: string;
    productId: string;
    quantity: number;
    expectedAt?: string | undefined;
    notes?: string | undefined;
  }): Promise<ReorderDraft> {
    let draft = await this.readDraft();
    if (draft === null) {
      draft = {
        supplierId: input.supplierId,
        expectedAt: input.expectedAt ?? null,
        notes: input.notes ?? null,
        items: [],
      };
    } else if (draft.supplierId !== input.supplierId) {
      throw new Error(
        `This draft is for supplier ${draft.supplierId}. Submit or clear it before starting an order for ${input.supplierId}.`,
      );
    }
    const existing = draft.items.find(
      (item) => item.productId === input.productId,
    );
    if (existing === undefined) {
      draft.items.push({
        productId: input.productId,
        quantity: input.quantity,
      });
    } else {
      existing.quantity += input.quantity;
    }
    if (input.expectedAt !== undefined) draft.expectedAt = input.expectedAt;
    if (input.notes !== undefined) draft.notes = input.notes;
    await this.writeDraft(draft);
    return draft;
  }

  async clearDraft(): Promise<void> {
    await this.ctx.storage.delete("draft");
    await this.ctx.storage.delete("lastTouch");
    await this.ctx.storage.deleteAlarm();
  }

  /**
   * The write window for this user. A Durable Object named for the user handles
   * every write for that user, so the read-modify-write below runs one call at a
   * time and parallel calls queue instead of racing past the limit.
   */
  async checkRateLimit(): Promise<{ allowed: boolean; retryAfter: number }> {
    const now = Date.now();
    let window = await this.ctx.storage.get<RateWindow>("rateWindow");
    if (
      window === undefined ||
      now - window.windowStart >= RATE_WINDOW_MS
    ) {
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
}
