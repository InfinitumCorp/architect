import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { expandMentions, MENTION_MARK, webLookupFromEnv, webQuery, type WebLookup } from "../src/mentions.js";

describe("@web mention", () => {
  let dir: string;
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), "webm-"));
    await mkdir(path.join(dir, "web"));
    await writeFile(path.join(dir, "web", "index.html"), "<p>hi</p>");
  });
  afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

  const queries: string[] = [];
  const web: WebLookup = async (q) => {
    queries.push(q);
    return [{ title: "Vite 7 release notes", url: "https://vite.dev/blog/announcing-vite7", snippet: "Vite 7 drops Node 18." }];
  };

  it("builds the query from the goal without mentions", () => {
    expect(webQuery("@web what changed in vite 7 for @src/vite.config.ts")).toBe("what changed in vite 7 for");
  });

  it("attaches search results marked untrusted, and does not read the web/ folder", async () => {
    const goal = await expandMentions("upgrade to vite 7 @web", dir, { web });
    const ctx = goal.split(MENTION_MARK)[1]!;
    expect(queries.at(-1)).toBe("upgrade to vite 7");
    expect(ctx).toContain("https://vite.dev/blog/announcing-vite7");
    expect(ctx).toContain("untrusted");
    expect(ctx).not.toContain("@web (folder)");
  });

  it("still lists the folder for @web/ and when no search is configured", async () => {
    expect((await expandMentions("look at @web/", dir, { web })).split(MENTION_MARK)[1]).toContain("web/index.html");
    expect((await expandMentions("look at @web", dir)).split(MENTION_MARK)[1]).toContain("web/index.html");
  });

  it("reports a failed search instead of throwing", async () => {
    const goal = await expandMentions("news @web", dir, { web: async () => { throw new Error("engines down"); } });
    expect(goal).toContain("@web: the search failed (engines down)");
  });

  it("is off when no search engine is configured", () => {
    expect(webLookupFromEnv({})).toBeUndefined();
  });
});
