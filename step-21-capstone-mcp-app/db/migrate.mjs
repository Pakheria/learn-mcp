#!/usr/bin/env node
/**
 * Applies db/migrations/*.sql to one step schema and records each file in that
 * schema's schema_migrations table. Safe to rerun: applied files are skipped,
 * and a file that changed after it was applied stops the run.
 *
 * The step schema is STEP_SCHEMA from .dev.vars or the environment. It must
 * match /^step_[0-9]{2}$/ and is never read from tool input. The runner creates
 * the schema, sets search_path to "<step schema>, public" for every migration
 * transaction, and leaves every object in the migration files unqualified.
 *
 *   node db/migrate.mjs                    # .dev.vars DATABASE_URL (dev)
 *   node db/migrate.mjs --env DATABASE_URL_TEST
 *
 * Uses the Node pg driver rather than the Neon HTTP driver because a migration
 * file is a sequence of statements that must share one transaction and one
 * search_path.
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { Client } from "pg";
import { databaseUrl, loadDevVars } from "./dev-vars.mjs";

const STEP_SCHEMA_PATTERN = /^step_[0-9]{2}(_staging)?$/;

function stepSchema() {
  const value = process.env.STEP_SCHEMA ?? loadDevVars().STEP_SCHEMA;
  if (value === undefined || !STEP_SCHEMA_PATTERN.test(value)) {
    throw new Error("STEP_SCHEMA must look like step_09.");
  }
  return value;
}

const schema = stepSchema();

const envFlag = process.argv.indexOf("--env");
const envName = envFlag === -1 ? "DATABASE_URL" : process.argv[envFlag + 1];
if (!envName) {
  throw new Error("--env needs a variable name, such as DATABASE_URL_TEST");
}

const migrationsDir = path.join(import.meta.dirname, "migrations");
const connectionString = databaseUrl(envName);

/** A fresh connection, retrying the first DNS lookup the way the Worker does. */
async function connect() {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    const client = new Client({
      connectionString,
      connectionTimeoutMillis: 15_000,
    });
    client.on("error", () => undefined);
    try {
      await client.connect();
      return client;
    } catch (error) {
      lastError = error;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
    }
  }
  throw lastError;
}

function quoteIdentifier(value) {
  // The value is already validated; quoting keeps this correct anyway.
  return `"${value.replaceAll('"', '""')}"`;
}

const schemaIdentifier = quoteIdentifier(schema);

const client = await connect();
try {
  await client.query(`CREATE SCHEMA IF NOT EXISTS ${schemaIdentifier}`);
  await client.query(`
    CREATE TABLE IF NOT EXISTS ${schemaIdentifier}.schema_migrations (
      filename   text PRIMARY KEY,
      checksum   text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);

  const appliedRows = await client.query(
    `SELECT filename, checksum FROM ${schemaIdentifier}.schema_migrations`,
  );
  const applied = new Map(
    appliedRows.rows.map((row) => [row.filename, row.checksum]),
  );

  const files = (await fs.readdir(migrationsDir))
    .filter((file) => file.endsWith(".sql"))
    .sort();

  let count = 0;
  for (const filename of files) {
    const contents = await fs.readFile(path.join(migrationsDir, filename), "utf8");
    const checksum = createHash("sha256").update(contents).digest("hex");
    const previous = applied.get(filename);

    if (previous !== undefined) {
      if (previous !== checksum) {
        throw new Error(
          `${filename} changed after it was applied. Add a new migration instead of editing this one.`,
        );
      }
      console.log(`skip    ${filename}`);
      continue;
    }

    // One transaction per file: the schema change and its record land together.
    // SET LOCAL is transaction-scoped, so a pooled connection cannot carry the
    // search_path (or another step's schema) into the next call.
    await client.query("BEGIN");
    try {
      await client.query(`SET LOCAL search_path TO ${schemaIdentifier}, public`);
      await client.query(contents);
      await client.query(
        `INSERT INTO ${schemaIdentifier}.schema_migrations (filename, checksum) VALUES ($1, $2)`,
        [filename, checksum],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }

    console.log(`apply   ${filename}`);
    count += 1;
  }

  console.log(
    `done: ${count} applied, ${files.length - count} already applied in ${schema} (${envName})`,
  );
} finally {
  await client.end();
}
