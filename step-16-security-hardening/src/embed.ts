import { env } from "cloudflare:workers";

/**
 * Embeddings for search by meaning.
 *
 * Production always uses Workers AI's bge-m3 (1,024 dimensions). Unit tests
 * and CI select the deterministic test embedder with EMBEDDER=test, so they
 * need no network and no account. The test embedder is never used unless a
 * binding explicitly asks for it; a missing or unknown value fails loudly.
 */

export const EMBEDDING_DIMENSIONS = 1024;
export const EMBEDDING_MODEL = "@cf/baai/bge-m3";

export class EmbeddingError extends Error {}

function assertVectors(vectors: number[][], expected: number): number[][] {
  if (vectors.length !== expected) {
    throw new EmbeddingError(
      `The embedding model returned ${vectors.length} vector(s) for ${expected} text(s).`,
    );
  }
  for (const [index, vector] of vectors.entries()) {
    if (vector.length !== EMBEDDING_DIMENSIONS) {
      throw new EmbeddingError(
        `Vector ${index} has ${vector.length} dimensions; ${EMBEDDING_MODEL} must return ${EMBEDDING_DIMENSIONS}.`,
      );
    }
    for (const value of vector) {
      if (!Number.isFinite(value)) {
        throw new EmbeddingError(`Vector ${index} contains a non-finite value.`);
      }
    }
  }
  return vectors;
}

async function aiEmbed(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const result = await env.AI.run(EMBEDDING_MODEL, { text: texts });
  const data = "data" in result ? result.data : undefined;
  if (!Array.isArray(data)) {
    throw new EmbeddingError(`${EMBEDDING_MODEL} returned no embeddings.`);
  }
  return assertVectors(data, texts.length);
}

const STOPWORDS = new Set([
  "the", "a", "an", "to", "of", "and", "or", "for", "is", "are", "in", "on",
  "with", "by", "from", "at", "as", "be", "this", "that", "it", "its", "may",
  "can", "must", "any", "all", "only", "if", "not", "no", "our", "their",
  "your", "you", "we", "i", "do", "does", "what", "which", "who", "how",
]);

function stem(token: string): string {
  // A deliberately small stemmer: enough to make "customer"/"customers",
  // "return"/"returned" and "approve"/"approval" the same bag-of-words slot,
  // without pretending to be a linguistic stemmer.
  if (token.length > 5 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
  if (token.length > 5 && token.endsWith("ing")) return token.slice(0, -3);
  if (token.length > 4 && token.endsWith("ed")) return token.slice(0, -2);
  if (token.length > 5 && token.endsWith("al")) return token.slice(0, -2);
  if (token.length > 4 && token.endsWith("es")) return token.slice(0, -2);
  if (token.length > 3 && token.endsWith("s")) return token.slice(0, -1);
  if (token.length > 4 && token.endsWith("e")) return token.slice(0, -1);
  return token;
}

function tokens(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((token) => !STOPWORDS.has(token))
    .map(stem);
}

/** FNV-1a, so the same word always lands in the same slot. */
function hashToken(token: string): number {
  let hash = 2166136261;
  for (let index = 0; index < token.length; index++) {
    hash ^= token.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * A bag-of-words embedding: shared words give a positive dot product, so a
 * question that reuses a rule's words ranks that rule first. It is lexical,
 * not semantic, which is why it only stands in for CI and never for the
 * measured run.
 */
export function deterministicEmbed(texts: string[]): number[][] {
  return texts.map((text) => {
    const vector = new Array<number>(EMBEDDING_DIMENSIONS).fill(0);
    for (const token of tokens(text)) {
      const index = hashToken(token) % EMBEDDING_DIMENSIONS;
      vector[index] = (vector[index] ?? 0) + 1;
    }
    const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
    return norm === 0 ? vector : vector.map((value) => value / norm);
  });
}

function embedder(): "ai" | "test" {
  const selected = env.EMBEDDER ?? "ai";
  if (selected !== "ai" && selected !== "test") {
    throw new EmbeddingError(
      `EMBEDDER must be "ai" or "test"; got "${selected}".`,
    );
  }
  return selected;
}

/** Embeds texts, failing loudly unless every vector has 1,024 dimensions. */
export async function embed(texts: string[]): Promise<number[][]> {
  return embedder() === "test"
    ? assertVectors(deterministicEmbed(texts), texts.length)
    : aiEmbed(texts);
}

/** pgvector accepts its text format; JSON arrays parse as the same shape. */
export function vectorLiteral(vector: number[]): string {
  return JSON.stringify(vector);
}
