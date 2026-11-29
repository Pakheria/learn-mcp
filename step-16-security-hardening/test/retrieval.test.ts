import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { copyOrgQueries } from "../db/copy-org.mjs";
import policies from "../evals/policies.json";
import productDescriptions from "../evals/products.json";
import retrieval from "../evals/retrieval.json";
import {
  SIMILARITY_THRESHOLD,
  embedProductDescriptions,
  findProducts,
  replacePolicyDocument,
  searchSalesPolicy,
} from "../src/retrieval";
import { withTenant } from "../src/tenant-db";
import {
  callTool,
  confirmedCallTool,
  getAccessToken,
  signUp,
  type TestUser,
} from "./oauth";
import { ownerTransaction } from "./sql";

/**
 * The retrieval question set from book lesson 19.16. With EMBEDDER=test (the
 * default for CI) it runs offline and enforces the baseline. With
 * EMBEDDER=ai it is the measured run against bge-m3 and prints the numbers.
 */

interface Question {
  id: string;
  question: string;
  expected: { documentId: string; line: number } | "abstain";
}

interface CompanyQuestions {
  variant: string;
  questions: Question[];
}

const questionSet = retrieval as {
  threshold: number;
  companies: Record<string, CompanyQuestions>;
};

const policyText = policies as Record<
  string,
  {
    discountLimit: number;
    documents: Array<{ documentId: string; title: string; content: string }>;
  }
>;

async function organizationOf(user: TestUser): Promise<string> {
  const row = await env.DB.prepare(
    "SELECT organization_id FROM member WHERE user_id = ? LIMIT 1",
  )
    .bind(user.userId)
    .first<{ organization_id: string }>();
  if (row === null) throw new Error(`no membership for ${user.userId}`);
  return row.organization_id;
}

let companyA: string;
let companyB: string;
let tokenA: string;

beforeAll(async () => {
  const userA = await signUp("Retrieval Company A");
  const userB = await signUp("Retrieval Company B");
  companyA = await organizationOf(userA);
  companyB = await organizationOf(userB);
  tokenA = await getAccessToken(userA);

  await ownerTransaction(copyOrgQueries(companyA));
  await ownerTransaction(copyOrgQueries(companyB));

  for (const [orgId, variant] of [
    [companyA, "standard"],
    [companyB, "conservative"],
  ] as const) {
    const policy = policyText[variant];
    if (policy === undefined) throw new Error(`no policy variant ${variant}`);
    await withTenant({ orgId, tier: "pool" }, async (db) => {
      for (const document of policy.documents) {
        await replacePolicyDocument(db, orgId, document);
      }
      await embedProductDescriptions(db, orgId, productDescriptions);
    });
  }
});

describe("step 09 retrieval: search by meaning cites or abstains", () => {
  it("returns a cited passage for a policy question", async () => {
    const result = await withTenant({ orgId: companyA, tier: "pool" }, (db) =>
      searchSalesPolicy(db, companyA, "What discount can repeat customers get?"),
    );
    expect(result.abstained).toBe(false);
    expect(result.passages.length).toBeGreaterThan(0);
    expect(result.passages[0]?.documentId).toBe("sales-discounts");
    expect(result.passages[0]?.line).toBe(2);
  });

  it("abstains on a question the policies do not cover", async () => {
    const result = await withTenant({ orgId: companyA, tier: "pool" }, (db) =>
      searchSalesPolicy(db, companyA, "Who won the football World Cup in 2018?"),
    );
    expect(result.abstained).toBe(true);
    expect(result.passages).toEqual([]);
    expect(result.message).toContain("do not cover");
  });

  it("returns a relevant product for a description query", async () => {
    const result = await withTenant({ orgId: companyA, tier: "pool" }, (db) =>
      findProducts(db, companyA, "something cold for dairy"),
    );
    expect(result.products.length).toBeGreaterThan(0);
    expect(
      result.products.some((product) =>
        product.description.toLowerCase().includes("cold"),
      ),
    ).toBe(true);
  });
});

describe("step 09 retrieval: company isolation", () => {
  it("never returns another company's discount passage", async () => {
    const a = await withTenant({ orgId: companyA, tier: "pool" }, (db) =>
      searchSalesPolicy(db, companyA, "What is the maximum repeat customer discount percent?"),
    );
    const aText = JSON.stringify(a.passages);
    expect(aText).toContain("15 percent");
    expect(aText).not.toContain("10 percent");

    const b = await withTenant({ orgId: companyB, tier: "pool" }, (db) =>
      searchSalesPolicy(db, companyB, "What is the maximum repeat customer discount percent?"),
    );
    const bText = JSON.stringify(b.passages);
    expect(bText).toContain("10 percent");
    expect(bText).not.toContain("15 percent");
  });
});

describe("step 09 retrieval: the question set", () => {
  it("reports found-in-top-three and abstention", async () => {
    let answerable = 0;
    let found = 0;
    let offTopic = 0;
    let abstained = 0;

    for (const [label, orgId] of [
      ["a", companyA],
      ["b", companyB],
    ] as const) {
      const company = questionSet.companies[label];
      if (company === undefined) throw new Error(`no questions for ${label}`);
      for (const item of company.questions) {
        const result = await withTenant({ orgId, tier: "pool" }, (db) =>
          searchSalesPolicy(db, orgId, item.question),
        );
        const expected = item.expected;
        if (expected === "abstain") {
          offTopic += 1;
          if (result.abstained) abstained += 1;
          continue;
        }
        answerable += 1;
        const hit = result.passages.some(
          (passage) =>
            passage.documentId === expected.documentId &&
            passage.line === expected.line,
        );
        if (hit) found += 1;
        else
          console.log(
            `miss ${item.id}: ${item.question} -> ${JSON.stringify(
              result.passages.map((passage) => [passage.documentId, passage.line]),
            )}`,
          );
      }
    }

    const embedder = String(env.EMBEDDER ?? "ai");
    console.log(
      `retrieval (${embedder}) foundInTopThree=${found}/${answerable} abstentions=${abstained}/${offTopic} threshold=${SIMILARITY_THRESHOLD}`,
    );

    // CI uses the deterministic embedder and enforces the baseline. The real
    // model run prints the measured numbers; its questions are tuned to hit the
    // same passages, but a model change should be reviewed by a person.
    if (embedder === "test") {
      expect(found).toBe(answerable);
      expect(abstained).toBe(offTopic);
    } else {
      expect(abstained).toBe(offTopic);
    }
  });
});

describe("step 09 retrieval: add_policy_document", () => {
  it("lets an admin replace a document and refuses a member or an oversized one", async () => {
    const added = await confirmedCallTool(tokenA, 1, "add_policy_document", {
      documentId: "field-safety",
      title: "Field safety rules",
      content:
        "1. Drivers must wear a seat belt at all times.\n2. Drivers must report every accident within 24 hours.",
    });
    expect(added.result?.isError).toBeUndefined();
    expect(added.result?.structuredContent?.["passageCount"]).toBe(2);

    const found = await callTool(tokenA, 2, "search_sales_policy", {
      question: "Drivers must report an accident within how many hours?",
    });
    expect(found.result?.isError).toBeUndefined();
    expect(
      JSON.stringify(found.result?.structuredContent),
    ).toContain("field-safety");

    const tooLarge = await confirmedCallTool(tokenA, 3, "add_policy_document", {
      documentId: "too-large",
      title: "Too large",
      content: `1. ${"x".repeat(9_000)}`,
    });
    expect(tooLarge.result?.isError).toBe(true);
    expect(tooLarge.result?.content?.[0]?.text).toContain("too large");

    const memberUser = await signUp("Retrieval Member");
    await env.DB.prepare(
      "UPDATE member SET organization_id = ?, role = 'member' WHERE user_id = ?",
    )
      .bind(companyA, memberUser.userId)
      .run();
    const memberToken = await getAccessToken(memberUser);
    const denied = await callTool(memberToken, 4, "add_policy_document", {
      documentId: "member-doc",
      title: "Member document",
      content: "1. Members may not add documents.",
    });
    expect(denied.result?.isError).toBe(true);
    expect(denied.result?.content?.[0]?.text).toContain("requires the admin role");
  });
});
