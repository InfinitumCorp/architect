import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { diagramFor, importEdges, resolveImport } from "../src/code-diagram.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "code-diagram-"));
  await mkdir(path.join(dir, "src", "lib"), { recursive: true });
  await mkdir(path.join(dir, "private"));
  await writeFile(path.join(dir, "src", "main.ts"), 'import { util } from "./lib/util.js";\nimport "./lib";\nexport { x } from "./lib/x";\nconst y = require("./lib/util");\nconst z = await import("../private/secret.ts");\nimport fs from "node:fs";\n');
  await writeFile(path.join(dir, "src", "lib", "util.ts"), 'import { x } from "./x";\nexport const util = 1;\n');
  await writeFile(path.join(dir, "src", "lib", "x.ts"), "export const x = 2;\n");
  await writeFile(path.join(dir, "src", "lib", "index.ts"), 'export * from "./x";\n');
  await writeFile(path.join(dir, "private", "secret.ts"), 'import { util } from "../src/lib/util";\n');
  await writeFile(path.join(dir, ".architectignore"), "private\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("import diagram", () => {
  it("reads relative imports of every JS/TS form and skips packages", () => {
    const specs = importEdges(
      'import a from "./a";\nexport * from "../b";\nconst c = require("./c");\nconst d = import("./d.js");\nimport e from "left-pad";\nimport "node:fs";',
    );
    expect(specs.sort()).toEqual(["../b", "./a", "./c", "./d.js"]);
  });

  it("reads multi-line and type-only imports, and ignores bare packages and absolute paths", () => {
    const specs = importEdges(
      'import type { A } from "./types";\nimport {\n  b,\n  c,\n} from "../multi";\nexport type { D } from "./d";\nimport f from "/abs/f";\nimport g from "@scope/pkg";',
    );
    expect(specs.sort()).toEqual(["../multi", "./d", "./types"]);
  });

  it("does not resolve past the project root or to non-source files", () => {
    const known = new Set(["a.ts", "data.json"]);
    expect(resolveImport("a.ts", "../outside", known)).toBeUndefined();
    expect(resolveImport("a.ts", "./data.json", known)).toBeUndefined();
  });

  it("resolves extensionless, .js-style, and index specifiers within the project only", () => {
    const known = new Set(["src/main.ts", "src/lib/util.ts", "src/lib/index.ts", "src/lib/x.ts"]);
    expect(resolveImport("src/main.ts", "./lib/util.js", known)).toBe("src/lib/util.ts");
    expect(resolveImport("src/main.ts", "./lib", known)).toBe("src/lib/index.ts");
    expect(resolveImport("src/lib/util.ts", "./x", known)).toBe("src/lib/x.ts");
    expect(resolveImport("src/main.ts", "./missing", known)).toBeUndefined();
  });

  it("draws a Mermaid graph of project imports and hides AI-ignored files", async () => {
    const d = await diagramFor(new CodebaseService(dir));
    expect(d.mermaid.startsWith("flowchart LR")).toBe(true);
    const pairs = d.edges.map((e) => `${e.from}>${e.to}`).sort();
    expect(pairs).toEqual(["src/lib/index.ts>src/lib/x.ts", "src/lib/util.ts>src/lib/x.ts", "src/main.ts>src/lib/index.ts", "src/main.ts>src/lib/util.ts", "src/main.ts>src/lib/x.ts"]);
    expect(d.mermaid).toContain('["src/lib/util.ts"]');
    expect(d.mermaid).not.toContain("private");
    expect(d.nodes.find((n) => n.path === "src/lib/x.ts")).toEqual({ path: "src/lib/x.ts", imports: 0, importedBy: 3 });
    expect(d.truncated).toBe(false);
  });

  it("caps the number of files it scans", async () => {
    const d = await diagramFor(new CodebaseService(dir), 1);
    expect(d.truncated).toBe(true);
  });
});
