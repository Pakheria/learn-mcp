#!/usr/bin/env node
/**
 * Loads the sales policies and product descriptions for one or more companies,
 * embedding them with Workers AI's bge-m3 and storing them in the step schema.
 *
 *   npm run embed                                   # org_demo in DATABASE_URL
 *   npm run embed -- --org <orgId> --variant standard
 *   npm run embed -- --env ENTERPRISE_DATABASE_URL --org <orgId> --variant conservative
 *
 * The script talks to the Workers AI REST API, not a test embedder: it is the
 * real seeding path. Credentials come from CLOUDFLARE_ACCOUNT_ID and
 * CLOUDFLARE_API_TOKEN in .dev.vars or the environment; when no API token is
 * set, the local Wrangler OAuth token is used as a development fallback.
 * Nothing is printed except counts and the company ids.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "pg";
import { databaseUrl, loadDevVars } from "./dev-vars.mjs";

const MODEL = "@cf/baai/bge-m3";
const DIMENSIONS = 1024;
const vars = loadDevVars();
const schema = process.env.STEP_SCHEMA ?? vars.STEP_SCHEMA;
if (schema === undefined || !/^step_[0-9]{2}$/.test(schema)) {
  throw new Error("STEP_SCHEMA must look like step_09.");
}

function flag(name) {
  const index = process.argv.indexOf(name);
  return index === -1 ? undefined : process.argv[index + 1];
}

function flags(name) {
  const values = [];
  for (let index = 2; index < process.argv.length; index++) {
    if (process.argv[index] === name && process.argv[index + 1]) {
      values.push(process.argv[index + 1]);
    }
  }
  return values;
}

const envName = flag("--env") ?? "DATABASE_URL";
const orgArgs = flags("--org");
const variantFlag = flag("--variant");
if (variantFlag !== undefined && !["standard", "conservative"].includes(variantFlag)) {
  throw new Error("--variant must be standard or conservative");
}

const policies = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "..", "evals", "policies.json"), "utf8"),
);
const productDescriptions = JSON.parse(
  fs.readFileSync(path.join(import.meta.dirname, "..", "evals", "products.json"), "utf8"),
);

const orgs = orgArgs.length > 0 ? orgArgs : ["org_demo"];

function wranglerOAuthToken() {
  const file = path.join(os.homedir(), ".wrangler", "config", "default.toml");
  if (!fs.existsSync(file)) return undefined;
  return /oauth_token\s*=\s*"([^"]+)"/.exec(fs.readFileSync(file, "utf8"))?.[1];
}

function usable(value) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    !value.includes("<") &&
    !value.includes("replace-with")
  );
}

const accountId = [process.env.CLOUDFLARE_ACCOUNT_ID, vars.CLOUDFLARE_ACCOUNT_ID].find(usable);
const apiToken = [
  process.env.CLOUDFLARE_API_TOKEN,
  vars.CLOUDFLARE_API_TOKEN,
  wranglerOAuthToken(),
].find(usable);
if (!accountId) {
  throw new Error("Add CLOUDFLARE_ACCOUNT_ID to .dev.vars or the environment.");
}
if (!apiToken) {
  throw new Error(
    "Add CLOUDFLARE_API_TOKEN to .dev.vars, or sign in with wrangler so its OAuth token is available.",
  );
}

async function embed(texts) {
  if (texts.length === 0) return [];
  const response = await fetch(
    `https://api.cloudflare.com/client/v4/accounts/${accountId}/ai/run/${MODEL}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ text: texts }),
    },
  );
  if (!response.ok) {
    throw new Error(`Workers AI ${response.status}: ${await response.text()}`);
  }
  const body = await response.json();
  const data = body.result?.data;
  if (!Array.isArray(data) || data.length !== texts.length) {
    throw new Error(`${MODEL} did not return one vector per text.`);
  }
  for (const vector of data) {
    if (!Array.isArray(vector) || vector.length !== DIMENSIONS) {
      throw new Error(`${MODEL} returned a vector without ${DIMENSIONS} dimensions.`);
    }
  }
  return data;
}

function vectorLiteral(vector) {
  return JSON.stringify(vector);
}

function rulesOf(content) {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const numbered = lines.filter((line) => /^\d+[.)]\s+/.test(line));
  const chosen = numbered.length > 0 ? numbered : lines;
  return chosen.map((line) => line.replace(/^\d+[.)]\s+/, "").trim()).filter(Boolean);
}

async function connect() {
  let lastError;
  for (let attempt = 0; attempt < 3; attempt++) {
    const client = new Client({
      connectionString: databaseUrl(envName),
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

const client = await connect();
try {
  for (const [index, orgId] of orgs.entries()) {
    const variant =
      variantFlag ?? (orgs.length > 1 && index === 1 ? "conservative" : "standard");
    const policy = policies[variant];
    if (!policy) throw new Error(`Unknown policy variant ${variant}`);

    // One transaction per company: its documents and products land together.
    await client.query("BEGIN");
    try {
      await client.query("SELECT set_config('search_path', $1, true)", [
        `${schema}, public`,
      ]);

      let passageCount = 0;
      for (const document of policy.documents) {
        const rules = rulesOf(document.content);
        const vectors = await embed(rules);

        const documentRow = await client.query(
          `INSERT INTO policy_documents (org_id, document_id, title, version, updated_at)
                VALUES ($1, $2, $3, 1, now())
           ON CONFLICT (org_id, document_id)
             DO UPDATE SET title = EXCLUDED.title,
                           version = policy_documents.version + 1,
                           updated_at = now()
             RETURNING version`,
          [orgId, document.documentId, document.title],
        );
        await client.query(
          "DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2",
          [orgId, document.documentId],
        );
        for (const [lineIndex, rule] of rules.entries()) {
          await client.query(
            `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
                  VALUES ($1, $2, $3, $4, $5::vector)`,
            [
              orgId,
              document.documentId,
              lineIndex + 1,
              rule,
              vectorLiteral(vectors[lineIndex]),
            ],
          );
          passageCount += 1;
        }
        console.log(
          `${orgId}: ${document.documentId} v${documentRow.rows[0]?.version} (${rules.length} rules)`,
        );
      }

      const productNames = Object.keys(productDescriptions);
      const productVectors = await embed(
        productNames.map((name) => productDescriptions[name]),
      );
      let productCount = 0;
      for (const [productIndex, name] of productNames.entries()) {
        const { rows } = await client.query(
          `UPDATE products
              SET description = $3, description_embedding = $4::vector
            WHERE org_id = $1 AND name = $2
            RETURNING product_id`,
          [
            orgId,
            name,
            productDescriptions[name],
            vectorLiteral(productVectors[productIndex]),
          ],
        );
        productCount += rows.length;
      }

      await client.query("COMMIT");
      console.log(
        `${orgId}: ${variant} policy, ${passageCount} passages, ${productCount} product descriptions (${schema} / ${envName})`,
      );
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    }
  }
} finally {
  await client.end();
}
