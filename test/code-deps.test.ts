import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CodebaseService } from "../src/code.js";
import { findDependencies, parseCargoToml, parseGoMod, parsePackageJson, parseRequirements } from "../src/code-assist.js";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "code-deps-"));
  await writeFile(path.join(dir, "package.json"), JSON.stringify({ dependencies: { a: "^1.0.0" }, devDependencies: { b: "2.x" } }));
  await writeFile(path.join(dir, "requirements.txt"), "# c\nflask>=2.0  # web\nrequests[socks]==2.31\n-r other.txt\n");
  await writeFile(path.join(dir, "go.mod"), "module x\n\nrequire (\n\tgithub.com/a/b v1.2.3 // indirect\n)\nrequire github.com/c/d v0.1.0\n");
  await writeFile(path.join(dir, "Cargo.toml"), '[package]\nname = "x"\n\n[dependencies]\nserde = "1"\ntokio = { version = "1.2", features = ["full"] }\n\n[dev-dependencies]\ncriterion = "0.5"\n');
  await writeFile(path.join(dir, ".architectignore"), "Cargo.toml\n");
});
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

describe("dependencies", () => {
  it("parses each manifest format", () => {
    expect(parsePackageJson('{"dependencies":{"a":"1"},"peerDependencies":{"p":"2"}}')).toEqual([{ name: "a", version: "1", kind: "runtime" }, { name: "p", version: "2", kind: "peer" }]);
    expect(parsePackageJson("not json")).toEqual([]);
    expect(parseRequirements("flask>=2.0 # w\nrequests[socks]==2.31\nnumpy\n-r x\n")).toEqual([
      { name: "flask", version: ">=2.0", kind: "runtime" }, { name: "requests", version: "==2.31", kind: "runtime" }, { name: "numpy", version: "*", kind: "runtime" }]);
    expect(parseGoMod("require (\n a/b v1.0.0\n)\nrequire c/d v2.0.0\nmodule m")).toEqual([{ name: "a/b", version: "v1.0.0", kind: "runtime" }, { name: "c/d", version: "v2.0.0", kind: "runtime" }]);
    expect(parseCargoToml('[dependencies]\nserde = "1"\nt = { version = "2", features = [] }\n[dev-dependencies]\nc = "3"\n')).toEqual([
      { name: "serde", version: "1", kind: "runtime" }, { name: "t", version: "2", kind: "runtime" }, { name: "c", version: "3", kind: "dev" }]);
  });
  it("lists manifests and hides AI-ignored ones", async () => {
    const r = await findDependencies(new CodebaseService(dir));
    expect(r.manifests.map((m) => m.file)).toEqual(["package.json", "requirements.txt", "go.mod"]);
    expect(r.manifests[0]!.dependencies.map((d) => d.name)).toEqual(["a", "b"]);
    expect(JSON.stringify(r)).not.toContain("serde");
  });
});
