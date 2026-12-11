import { describe, expect, it } from "vitest";
// @ts-expect-error: createCrawler and extractText are not in the public typings
import { createCrawler, extractText, isPublicUrl } from "../src/search/search.mjs";

describe("search page fetching", () => {
  it("treats a trailing-dot host as the host it names", () => {
    for (const url of ["http://localhost./", "http://metadata.google.internal./", "http://db.internal./", "http://printer.local../"]) {
      expect(isPublicUrl(url)).toBe(false);
    }
    expect(isPublicUrl("https://example.com./")).toBe(true);
  });

  it("does not follow a robots.txt redirect to a private address", async () => {
    const asked: string[] = [];
    const crawl = createCrawler({
      fetch: async (url: string) => {
        asked.push(url);
        if (url.endsWith("/robots.txt")) return new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest" } });
        return new Response("<p>hello</p>", { headers: { "content-type": "text/html" } });
      },
    });
    expect((await crawl("https://example.com/page"))?.text).toBe("hello");
    expect(asked.some((u) => u.includes("169.254"))).toBe(false);
  });

  it("gives up on a body that stalls after the headers", async () => {
    const crawl = createCrawler({
      robots: false,
      timeoutMs: 100,
      fetch: async () => new Response(new ReadableStream({ start: (c) => c.enqueue(new TextEncoder().encode("<p>partial</p>")) }), { headers: { "content-type": "text/html" } }),
    });
    expect((await crawl("https://example.com/"))?.text).toBe("partial");
  });
});

describe("extractText", () => {
  it("keeps the title, description and main text and drops scripts", () => {
    const page = extractText(
      `<html><head><title>T</title><meta content="About it" name="description"></head><body><!-- c --><nav>menu</nav><script>x()</script><p>Body <b>text</b></p><footer>f</footer></body></html>`,
    );
    expect(page).toMatchObject({ title: "T", description: "About it" });
    expect(page.text).toContain("Body text");
    expect(page.text).not.toMatch(/menu|x\(\)| c /);
  });

  it("stays fast on a page built to make regexes backtrack", () => {
    const started = Date.now();
    for (const unit of ["<", "<form ", "<title>", "<!--", "<article>", "<nav ", "<meta ", "<p "]) extractText(unit.repeat(100_000));
    expect(Date.now() - started).toBeLessThan(5_000);
  });
});
