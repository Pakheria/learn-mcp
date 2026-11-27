#!/usr/bin/env node
/**
 * Applies db/migrations/*.sql in filename order and records each file in
 * schema_migrations. Safe to rerun: applied files are skipped, and a file that
 * changed after it was applied stops the run instead of being applied twice.
 *
 *   node db/migrate.mjs                    # .dev.vars DATABASE_URL (dev)
 *   node db/migrate.mjs --env DATABASE_URL_TEST
 */
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { neon } from "@neondatabase/serverless";
import { databaseUrl } from "./dev-vars.mjs";
import { splitStatements } from "./split-sql.mjs";

const envFlag = process.argv.indexOf("--env");
const envName = envFlag === -1 ? "DATABASE_URL" : process.argv[envFlag + 1];
if (!envName) {
  throw new Error("--env needs a variable name, such as DATABASE_URL_TEST");
}

const migrationsDir = path.join(import.meta.dirname, "migrations");
const sql = neon(databaseUrl(envName));

await sql.query(`
  CREATE TABLE IF NOT EXISTS schema_migrations (
    filename   text PRIMARY KEY,
    checksum   text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
  )
`);

const appliedRows = await sql.query(
  "SELECT filename, checksum FROM schema_migrations",
);
const applied = new Map(
  appliedRows.map((row) => [row.filename, row.checksum]),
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

  const statements = splitStatements(contents);
  if (statements.length === 0) {
    throw new Error(`${filename} has no statements`);
  }

  // One transaction per file: the schema change and its record land together,
  // so a failed migration leaves nothing half-applied.
  await sql.transaction([
    ...statements.map((statement) => sql.query(statement)),
    sql.query(
      "INSERT INTO schema_migrations (filename, checksum) VALUES ($1, $2)",
      [filename, checksum],
    ),
  ]);

  console.log(`apply   ${filename} (${statements.length} statements)`);
  count += 1;
}

console.log(`done: ${count} applied, ${files.length - count} already applied`);
