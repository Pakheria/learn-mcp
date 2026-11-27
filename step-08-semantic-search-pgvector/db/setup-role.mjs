#!/usr/bin/env node
/**
 * Gives the connector role a password so the Worker (through Hyperdrive) can
 * sign in as it. Migration 005 creates the role and its grants; this script
 * only turns LOGIN on and sets the password, which must never live in a
 * tracked file.
 *
 *   node db/setup-role.mjs                      # owner URL for the dev branch
 *   node db/setup-role.mjs --env DATABASE_URL_TEST
 *
 * The password comes from APP_CONNECTOR_PASSWORD in .dev.vars. Store the
 * resulting connection string only in .dev.vars and as a Wrangler secret.
 */
import { neon } from "@neondatabase/serverless";
import { databaseUrl, loadDevVars } from "./dev-vars.mjs";

const envFlag = process.argv.indexOf("--env");
const envName = envFlag === -1 ? "DATABASE_URL" : process.argv[envFlag + 1];
if (!envName) {
  throw new Error("--env needs a variable name, such as DATABASE_URL_TEST");
}

const vars = loadDevVars();
const password = vars.APP_CONNECTOR_PASSWORD;
if (!password) {
  throw new Error("Add APP_CONNECTOR_PASSWORD to .dev.vars first.");
}
const schema = process.env.STEP_SCHEMA ?? vars.STEP_SCHEMA;
if (schema === undefined || !/^step_[0-9]{2}$/.test(schema)) {
  throw new Error("STEP_SCHEMA must look like step_08.");
}
// The value is interpolated into ALTER ROLE, which does not take parameters,
// so keep it to characters that need no quoting or escaping.
if (!/^[A-Za-z0-9_-]{24,}$/.test(password)) {
  throw new Error(
    "APP_CONNECTOR_PASSWORD must be 24+ characters of A-Z, a-z, 0-9, _ or -.",
  );
}

const sql = neon(databaseUrl(envName));

await sql.query(
  `ALTER ROLE app_connector WITH LOGIN PASSWORD '${password}'`,
);

const [role] = await sql.query(
  `SELECT rolname, rolcanlogin, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole
     FROM pg_roles WHERE rolname = 'app_connector'`,
);
if (!role) {
  throw new Error("app_connector does not exist. Run the migrations first.");
}

const owned = await sql.query(
  `SELECT count(*)::int AS n
     FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = $1 AND pg_get_userbyid(c.relowner) = 'app_connector'`,
  [schema],
);

console.log(`app_connector can log in on ${envName}`);
console.log(
  `  superuser=${role.rolsuper} bypassrls=${role.rolbypassrls} createdb=${role.rolcreatedb} createrole=${role.rolcreaterole}`,
);
console.log(`  tables owned by app_connector: ${owned[0]?.n ?? 0}`);
console.log("  password set from APP_CONNECTOR_PASSWORD (not printed)");
