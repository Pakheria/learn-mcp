import fs from "node:fs";

/**
 * Reads .dev.vars without a dependency. Never logs the values.
 * Format is one KEY=VALUE per line; blank lines and # comments are skipped.
 */
export function loadDevVars(file = ".dev.vars") {
  if (!fs.existsSync(file)) {
    throw new Error(`${file} not found. Copy .dev.vars.example and fill it in.`);
  }

  const vars = {};
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const equals = trimmed.indexOf("=");
    if (equals === -1) continue;
    vars[trimmed.slice(0, equals).trim()] = trimmed.slice(equals + 1).trim();
  }
  return vars;
}

/** The connection string for one of the database variables in .dev.vars. */
export function databaseUrl(name = "DATABASE_URL") {
  const value = loadDevVars()[name];
  if (!value) {
    throw new Error(`.dev.vars has no ${name}. Add it before running this script.`);
  }
  if (value.includes("<") || value.includes("replace-with")) {
    throw new Error(`.dev.vars ${name} still holds a placeholder value.`);
  }
  return value;
}
