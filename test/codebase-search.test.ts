import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { queryTerms, searchCodebase, tokenize } from "../src/codebase-search.js";
import { expandMentions, MENTION_MARK } from "../src/mentions.js";

describe("codebase search (@codebase)", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "cbs-"));
    await mkdir(path.join(dir, "src"), { recursive: true });
    await mkdir(path.join(dir, "node_modules", "dep"), { recursive: true });
    await mkdir(path.join(dir, "secret"), { recursive: true });
    await writeFile(
      path.join(dir, "src", "billing.ts"),
      ["export function chargeInvoice(invoiceId: string) {", "  // charge the customer's card for an invoice", "  return stripe.charge(invoiceId);", "}"].join("\n"),
    );
    await writeFile(path.join(dir, "src", "auth.ts"), "export function parseUserToken(token: string) {\n  return verifyJwt(token);\n}\n");
    const long = Array.from({ length: 200 }, (_, i) => (i === 150 ? "const retryBackoffMs = 500; // retry backoff" : `const filler${i} = ${i};`));
    await writeFile(path.join(dir, "src", "net.ts"), long.join("\n"));
    await writeFile(path.join(dir, "node_modules", "dep", "index.js"), "function chargeInvoice() {}");
    await writeFile(path.join(dir, "secret", "keys.ts"), "export const invoice = 'charge invoice secret';");
    await writeFile(path.join(dir, ".architectignore"), "secret/\n");
    await writeFile(path.join(dir, "logo.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0]));
  });
  afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  it("splits identifiers into words and keeps the whole name", () => {
    expect(tokenize("parseUserToken parse_user_token HTTPServer")).toEqual(
      expect.arrayContaining(["parse", "user", "token", "parseusertoken", "http", "server"]),
    );
    expect(queryTerms("where do we charge the invoice?")).toEqual(["charge", "invoice"]);
  });

  it("ranks the relevant file first and skips dependencies, ignored and binary files", async () => {
    const hits = await searchCodebase(dir, "how do we charge an invoice");
    expect(hits[0]!.path).toBe("src/billing.ts");
    expect(hits.map((h) => h.path)).not.toContain("node_modules/dep/index.js");
    expect(hits.map((h) => h.path)).not.toContain("secret/keys.ts");
    expect(hits.map((h) => h.path)).not.toContain("logo.png");
  });

  it("finds a camelCase name from plain words, and returns the right lines of a long file", async () => {
    expect((await searchCodebase(dir, "parse user token"))[0]!.path).toBe("src/auth.ts");
    const hit = (await searchCodebase(dir, "retry backoff"))[0]!;
    expect(hit.path).toBe("src/net.ts");
    expect(hit.startLine).toBeLessThanOrEqual(151);
    expect(hit.endLine).toBeGreaterThanOrEqual(151);
    expect(hit.text).toContain("retryBackoffMs");
  });

  it("returns nothing for an empty or stop-word query, and honours max", async () => {
    expect(await searchCodebase(dir, "")).toEqual([]);
    expect(await searchCodebase(dir, "what is the")).toEqual([]);
    expect((await searchCodebase(dir, "const filler", { max: 2 })).length).toBeLessThanOrEqual(2);
  });

  it("attaches the passages to a goal that says @codebase", async () => {
    const goal = await expandMentions("@codebase where do we charge an invoice?", dir);
    const ctx = goal.split(MENTION_MARK)[1]!;
    expect(ctx).toContain("@codebase (the passages most relevant to");
    expect(ctx).toContain("src/billing.ts:1-4");
    expect(ctx).toContain("stripe.charge");
    expect(ctx).not.toContain("charge invoice secret");
  });

  it("treats @codebase as a folder when the project has one", async () => {
    await mkdir(path.join(dir, "codebase"));
    await writeFile(path.join(dir, "codebase", "x.md"), "x");
    const ctx = (await expandMentions("look at @codebase", dir)).split(MENTION_MARK)[1]!;
    expect(ctx).toContain("@codebase (folder)");
    await rm(path.join(dir, "codebase"), { recursive: true });
  });
});
