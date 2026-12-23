import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { readGeoSettings, writeGeoSettings } from "../src/geo/settings.js";

async function withDir(fn: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "geo-settings-"));
  try { await fn(dir); } finally { await rm(dir, { recursive: true, force: true }); }
}

describe("geo settings persistence", () => {
  it("keeps unrelated keys and creates missing directories", async () => {
    await withDir(async (dir) => {
      const file = path.join(dir, "nested", "settings.json");
      await writeGeoSettings(file, true);
      expect(readGeoSettings(file).geoRouting).toBe(true);
      await writeFile(file, JSON.stringify({ other: 1, geoRouting: true }));
      await writeGeoSettings(file, false);
      expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ other: 1, geoRouting: false });
    });
  });

  it("recovers from corrupt or non-object files", async () => {
    await withDir(async (dir) => {
      const file = path.join(dir, "settings.json");
      for (const bad of ["{not json", "[1,2]", "null"]) {
        await writeFile(file, bad);
        expect(readGeoSettings(file).geoRouting).toBe(false);
        await writeGeoSettings(file, true);
        expect(JSON.parse(await readFile(file, "utf8"))).toEqual({ geoRouting: true });
      }
    });
  });

  it("only treats a literal true as on and defaults off without a file", () => {
    expect(readGeoSettings(undefined).geoRouting).toBe(false);
    expect(readGeoSettings(path.join(tmpdir(), "no-such-geo-settings.json")).geoRouting).toBe(false);
  });
});
