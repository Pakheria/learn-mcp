import { z } from "zod";

/**
 * The one payload shape the records-table widget understands.
 *
 * A draft order, an import's progress and the recent events list all become a
 * small table the same way, so the model can show any of them with one screen
 * instead of the server needing one widget per tool. The columns carry the
 * formatting, which keeps money formatting out of the model's hands.
 */
export const recordsViewSchema = z.object({
  title: z.string(),
  columns: z.array(
    z.object({
      key: z.string(),
      label: z.string(),
      format: z.enum(["text", "money", "count"]),
    }),
  ),
  rows: z.array(
    z.record(z.string(), z.union([z.string(), z.number(), z.null()])),
  ),
  note: z.string(),
});

export type RecordsView = z.infer<typeof recordsViewSchema>;
