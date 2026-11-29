import type { Queryable } from "./db";
import { embed, vectorLiteral } from "./embed";

/**
 * Search by meaning, kept inside one company and one step schema.
 *
 * Passages, embeddings and product descriptions live in the same tables and
 * under the same forced row-level security as the rest of the business data.
 * Every query also names its company, so a missing RLS setting cannot turn a
 * filter into a cross-company read.
 */

/** Below this similarity the policies do not answer the question. */
export const SIMILARITY_THRESHOLD = 0.42;

export const MAX_POLICY_CONTENT = 8_000;
export const MAX_POLICY_RULES = 40;

/** A failure the model can recover from: say what to fix, change nothing. */
export class RetrievalError extends Error {}

export interface PolicyPassage {
  documentId: string;
  title: string;
  line: number;
  content: string;
  similarity: number;
}

export interface PolicySearch {
  abstained: boolean;
  passages: PolicyPassage[];
  message: string;
}

export interface ProductMatch {
  productId: string;
  name: string;
  description: string;
  price: string;
  similarity: number;
}

const SEARCH_POLICY_SQL = `SELECT p.document_id AS "documentId",
                                  d.title AS title,
                                  p.line AS line,
                                  p.content AS content,
                                  round((1 - (p.embedding <=> $3::vector))::numeric, 4)::float8 AS similarity
                             FROM policy_passages p
                             JOIN policy_documents d
                               ON d.org_id = p.org_id AND d.document_id = p.document_id
                            WHERE p.org_id = $1
                              AND 1 - (p.embedding <=> $3::vector) >= $2
                            ORDER BY p.embedding <=> $3::vector
                            LIMIT 3`;

const FIND_PRODUCTS_SQL = `SELECT product_id AS "productId",
                                  name,
                                  description,
                                  price::text AS price,
                                  round((1 - (description_embedding <=> $3::vector))::numeric, 4)::float8 AS similarity
                             FROM products
                            WHERE org_id = $1
                              AND description_embedding IS NOT NULL
                              AND 1 - (description_embedding <=> $3::vector) >= $2
                            ORDER BY description_embedding <=> $3::vector
                            LIMIT $4`;

export async function searchSalesPolicy(
  db: Queryable,
  orgId: string,
  question: string,
  threshold = SIMILARITY_THRESHOLD,
): Promise<PolicySearch> {
  const [vector] = await embed([question]);
  if (vector === undefined) throw new RetrievalError("The question could not be embedded.");

  const { rows } = await db.query(SEARCH_POLICY_SQL, [
    orgId,
    threshold,
    vectorLiteral(vector),
  ]);
  const passages = rows as unknown as PolicyPassage[];
  if (passages.length === 0) {
    return {
      abstained: true,
      passages: [],
      message:
        "The policies do not cover this question. Tell the user the documents do not answer it, and suggest asking their manager instead of guessing.",
    };
  }
  return {
    abstained: false,
    passages,
    message:
      "Answer only from these passages. Cite the document and line after every claim.",
  };
}

export async function findProducts(
  db: Queryable,
  orgId: string,
  query: string,
  limit = 5,
): Promise<{ products: ProductMatch[]; message: string }> {
  const [vector] = await embed([query]);
  if (vector === undefined) throw new RetrievalError("The query could not be embedded.");

  const { rows } = await db.query(FIND_PRODUCTS_SQL, [
    orgId,
    SIMILARITY_THRESHOLD,
    vectorLiteral(vector),
    limit,
  ]);
  const products = rows as unknown as ProductMatch[];
  return {
    products,
    message:
      products.length === 0
        ? "No product descriptions were close enough to the query."
        : "Answer from these products and say which one fits the question.",
  };
}

/**
 * Splits a document into one passage per rule. Numbered lines are the rules;
 * a document without numbers is split one non-empty line at a time.
 */
export function splitRules(content: string): string[] {
  const lines = content
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const numbered = lines.filter((line) => /^\d+[.)]\s+/.test(line));
  const chosen = numbered.length > 0 ? numbered : lines;
  return chosen
    .map((line) => line.replace(/^\d+[.)]\s+/, "").trim())
    .filter((line) => line.length > 0);
}

export interface PolicyDocumentInput {
  documentId: string;
  title: string;
  content: string;
}

export interface StoredPolicyDocument {
  documentId: string;
  title: string;
  version: number;
  passageCount: number;
}

/**
 * Replaces one company's document in a single transaction: the document row,
 * its passages and their embeddings land together. The caller runs this inside
 * `withTenant`, so the transaction-local company and schema are already set.
 */
export async function replacePolicyDocument(
  db: Queryable,
  orgId: string,
  document: PolicyDocumentInput,
): Promise<StoredPolicyDocument> {
  if (document.content.length > MAX_POLICY_CONTENT) {
    throw new RetrievalError(
      `The document is too large. Keep it under ${MAX_POLICY_CONTENT} characters.`,
    );
  }
  const rules = splitRules(document.content);
  if (rules.length === 0) {
    throw new RetrievalError("The document has no rules to store.");
  }
  if (rules.length > MAX_POLICY_RULES) {
    throw new RetrievalError(
      `The document has ${rules.length} rules; keep it to ${MAX_POLICY_RULES} or fewer.`,
    );
  }

  const vectors = await embed(rules);

  const documentRow = await db.query(
    `INSERT INTO policy_documents (org_id, document_id, title, version, updated_at)
          VALUES ($1, $2, $3, 1, now())
     ON CONFLICT (org_id, document_id)
       DO UPDATE SET title = EXCLUDED.title,
                     version = policy_documents.version + 1,
                     updated_at = now()
       RETURNING version`,
    [orgId, document.documentId, document.title],
  );

  // The old passages are replaced, never merged, so an answer can never cite
  // a rule the company removed.
  await db.query(
    "DELETE FROM policy_passages WHERE org_id = $1 AND document_id = $2",
    [orgId, document.documentId],
  );

  for (const [index, rule] of rules.entries()) {
    const vector = vectors[index];
    if (vector === undefined) throw new RetrievalError("A rule could not be embedded.");
    await db.query(
      `INSERT INTO policy_passages (org_id, document_id, line, content, embedding)
            VALUES ($1, $2, $3, $4, $5::vector)`,
      [orgId, document.documentId, index + 1, rule, vectorLiteral(vector)],
    );
  }

  return {
    documentId: document.documentId,
    title: document.title,
    version: Number(documentRow.rows[0]?.version ?? 1),
    passageCount: rules.length,
  };
}

/** Embeds a product's description by name, leaving products without one alone. */
export async function embedProductDescriptions(
  db: Queryable,
  orgId: string,
  descriptions: Record<string, string>,
): Promise<number> {
  const names = Object.keys(descriptions);
  if (names.length === 0) return 0;
  const vectors = await embed(
    names.map((name) => descriptions[name] ?? ""),
  );

  let updated = 0;
  for (const [index, name] of names.entries()) {
    const vector = vectors[index];
    if (vector === undefined) throw new RetrievalError(`${name} could not be embedded.`);
    const { rows } = await db.query(
      `UPDATE products
          SET description = $3, description_embedding = $4::vector
        WHERE org_id = $1 AND name = $2
        RETURNING product_id`,
      [orgId, name, descriptions[name], vectorLiteral(vector)],
    );
    updated += rows.length;
  }
  return updated;
}

/**
 * Every query above, so the isolation suite can assert each one names its
 * company as a second lock behind row-level security.
 */
export const RETRIEVAL_READ_SQL: readonly string[] = [
  SEARCH_POLICY_SQL,
  FIND_PRODUCTS_SQL,
];
