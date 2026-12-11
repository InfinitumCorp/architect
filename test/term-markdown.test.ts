import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain JavaScript module outside src/
import { escapeHtml, highlightLine, renderMarkdown } from "../web/term/term-markdown.js";

describe("terminal markdown", () => {
  it("escapes HTML in every path", () => {
    expect(escapeHtml(`<img src=x onerror="a">&'`)).toBe("&lt;img src=x onerror=&quot;a&quot;&gt;&amp;&#39;");
    expect(renderMarkdown("<script>alert(1)</script>")).toBe("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>");
    expect(renderMarkdown("`<b>`")).toBe("<p><code>&lt;b&gt;</code></p>");
  });

  it("colours keywords, strings, numbers and comments", () => {
    const html = highlightLine('const n = 42; // note "x"');
    expect(html).toContain('<span class="tk-k">const</span>');
    expect(html).toContain('<span class="tk-n">42</span>');
    expect(html).toContain('<span class="tk-c">// note &quot;x&quot;</span>');
    expect(highlightLine('let s = "hi";')).toContain('<span class="tk-s">&quot;hi&quot;</span>');
  });

  it("renders fenced code blocks with their language and escaped content", () => {
    const html = renderMarkdown("Try:\n```ts\nif (a < b) return 1;\n```\nDone.");
    expect(html).toContain('<p>Try:</p>');
    expect(html).toContain('<pre class="tk-block" data-lang="ts">');
    expect(html).toContain("&lt;");
    expect(html).toContain("<p>Done.</p>");
  });

  it("renders headings, lists, bold, and paragraph breaks", () => {
    const html = renderMarkdown("## Plan\n- **one** step\n- two\n\nclosing line");
    expect(html).toContain("<h4>Plan</h4>");
    expect(html).toContain("<ul><li><strong>one</strong> step</li><li>two</li></ul>");
    expect(html).toContain("<p>closing line</p>");
  });

  it("keeps an unterminated fence as code until the end", () => {
    expect(renderMarkdown("```\nopen")).toContain("open</pre>");
  });
});
