import { describe, expect, it } from "vitest";
import { hostAllowed } from "../src/instruments/playwright-mcp.js";

describe("Playwright MCP navigation guard", () => {
  it("allows http(s) and data: URLs without an allowlist", () => {
    expect(hostAllowed("https://example.com/a", [])).toBe(true);
    expect(hostAllowed("http://example.com/", [])).toBe(true);
    expect(hostAllowed("data:text/html,hi", [])).toBe(true);
  });

  it("refuses local files and browser internals even without an allowlist", () => {
    for (const url of ["file:///etc/passwd", "chrome://settings", "view-source:https://example.com", "javascript:alert(1)", "about:blank", "ftp://example.com/x"]) {
      expect(hostAllowed(url, []), url).toBe(false);
    }
  });

  it("refuses unparseable URLs", () => {
    expect(hostAllowed("not a url", [])).toBe(false);
    expect(hostAllowed("", ["example.com"])).toBe(false);
  });

  it("enforces the allowlist on http(s) hosts, including subdomains, case-insensitively", () => {
    const hosts = ["Example.com"];
    expect(hostAllowed("https://example.com/", hosts)).toBe(true);
    expect(hostAllowed("https://app.EXAMPLE.com/", hosts)).toBe(true);
    expect(hostAllowed("https://evil-example.com/", hosts)).toBe(false);
    expect(hostAllowed("https://example.com.evil.net/", hosts)).toBe(false);
    expect(hostAllowed("file:///example.com", hosts)).toBe(false);
  });
});
