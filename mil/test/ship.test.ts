import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(fileURLToPath(new URL("..", import.meta.url)));
const repo = join(root, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name === "dist" || name === ".git") continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

function licenseOf(pkg: { license?: unknown; licenses?: unknown }): string {
  if (typeof pkg.license === "string") return pkg.license;
  if (pkg.license && typeof pkg.license === "object" && "type" in pkg.license) return String((pkg.license as { type: unknown }).type);
  return "";
}

const ALLOWED = /^(MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|0BSD|BlueOak-1\.0\.0|Unlicense|CC0-1\.0|MPL-2\.0)$/;

describe("ship", () => {
  it("is Apache-2.0, with no runtime dependencies", () => {
    const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
      license: string;
      dependencies?: Record<string, string>;
      private: boolean;
    };
    expect(pkg.license).toBe("Apache-2.0");
    expect(pkg.dependencies ?? {}).toEqual({});
    expect(pkg.private).toBe(true);
    expect(readFileSync(join(root, "LICENSE"), "utf8")).toContain("Apache License");
    expect(readFileSync(join(root, "LICENSE"), "utf8")).toContain("Version 2.0");
  });

  it("does not depend on GPL or AGPL code", () => {
    const problems: string[] = [];
    for (const name of readdirSync(join(root, "node_modules"))) {
      if (name === ".bin") continue;
      const dir = join(root, "node_modules", name);
      if (!statSync(dir).isDirectory()) continue;
      const packages = name.startsWith("@")
        ? readdirSync(dir).map((child) => join(dir, child, "package.json"))
        : [join(dir, "package.json")];
      for (const file of packages) {
        let pkg: { name?: string; license?: unknown; licenses?: unknown };
        try {
          pkg = JSON.parse(readFileSync(file, "utf8"));
        } catch {
          continue;
        }
        if (!pkg.name) continue;
        const license = licenseOf(pkg);
        const choices = license.split(/\s+OR\s+/i).map((part) => part.replace(/[()]/g, "").trim());
        const ok = choices.some((choice) => choice.split(/\s+AND\s+/i).every((piece) => ALLOWED.test(piece.trim())));
        if (!ok) problems.push(`${pkg.name} ${license || "(no license)"}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("stays out of the commercial program", () => {
    const roots = ["src", "web", "extension", "desktop", "android"].map((dir) => join(repo, dir));
    const hits: string[] = [];
    for (const dir of roots) {
      let files: string[] = [];
      try {
        files = walk(dir);
      } catch {
        continue;
      }
      for (const file of files) {
        if (!/\.(ts|tsx|js|mjs|cjs|java|kt)$/.test(file)) continue;
        const text = readFileSync(file, "utf8");
        if (/architect-mil|from ["'][^"']*\/mil\//.test(text)) hits.push(relative(repo, file));
      }
    }
    expect(hits).toEqual([]);
    const milSrc = walk(join(root, "src")).filter((file) => file.endsWith(".ts"));
    const coupled = milSrc.filter((file) => /from ["'][^"']*\.\.\/\.\.\/src\//.test(readFileSync(file, "utf8")));
    expect(coupled).toEqual([]);
  });

  it("documents commander approval, ODIN, and the three assignees", () => {
    const readme = readFileSync(join(root, "README.md"), "utf8");
    for (const phrase of ["commander", "ODIN", "people", "aircraft", "systems", "Apache-2.0"]) {
      expect(readme.toLowerCase()).toContain(phrase.toLowerCase());
    }
    for (const doc of ["approval-gates.md", "odin.md", "packaging.md", "ship.md"]) {
      expect(readFileSync(join(root, "docs", doc), "utf8").length).toBeGreaterThan(200);
    }
  });

  it("has no bypass switch in the source", () => {
    const src = walk(join(root, "src"))
      .filter((file) => file.endsWith(".ts"))
      .map((file) => readFileSync(file, "utf8"))
      .join("\n");
    expect(src).not.toMatch(/skipApproval|standing\.irreversible/);
    expect(src).not.toMatch(/BEGIN (RSA |OPENSSH )?PRIVATE KEY|api[_-]?key\s*[:=]\s*["'][A-Za-z0-9]{16,}/i);
  });
});
