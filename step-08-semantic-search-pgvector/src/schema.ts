import { env } from "cloudflare:workers";

const STEP_SCHEMA_PATTERN = /^step_[0-9]{2}$/;

/**
 * The step's Postgres schema. It comes only from the Worker's own variable,
 * never from a token, tool argument or request body, so no caller can choose
 * which schema a query runs in.
 */
export function validateStepSchema(value: string | undefined): string {
  if (value === undefined || !STEP_SCHEMA_PATTERN.test(value)) {
    throw new Error("STEP_SCHEMA must match step_NN, such as step_08.");
  }
  return value;
}

export const STEP_SCHEMA = validateStepSchema(env.STEP_SCHEMA);

/** The search_path set transaction-locally for every tenant query. */
export const STEP_SEARCH_PATH = `${STEP_SCHEMA}, public`;
