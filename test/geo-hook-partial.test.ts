import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { encodeGeoIpList, encodeGeoSiteList } from "../src/geo/dat.js";
import { GeoHook } from "../src/geo/hook.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
});
const tmp = async () => {
  const d = await mkdtemp(path.join(tmpdir(), "geo-partial-"));
  dirs.push(d);
  return d;
};
const env = { INFINITUM_GEO_ENABLED: "1" };
const site = encodeGeoSiteList([{ category: "example", domains: [{ type: 2, value: "example.com" }] }]);
const ip = encodeGeoIpList([{ country: "ZZ", inverse: false, cidrs: [{ ip: Uint8Array.from([203, 0, 113, 0]), prefix: 24 }] }]);

describe("GeoHook partial datasets", () => {
  it("keeps domain lookups working when geoip.dat is corrupt", async () => {
    const dir = await tmp();
    await writeFile(path.join(dir, "geoip.dat"), Uint8Array.from([0x0a, 0xff, 0xff]));
    await writeFile(path.join(dir, "geosite.dat"), site);
    const hook = new GeoHook({ datasetDir: dir, env });
    expect(hook.noteFor({ host: "example.com" })).toBe("geo example.com: categories example");
    expect(hook.noteFor({ host: "203.0.113.5" })).toBe("geo 203.0.113.5: country unknown");
  });

  it("loads datasets once and ignores later file changes", async () => {
    const dir = await tmp();
    await writeFile(path.join(dir, "geoip.dat"), ip);
    await writeFile(path.join(dir, "geosite.dat"), site);
    const hook = new GeoHook({ datasetDir: dir, env });
    expect(hook.noteFor({ host: "203.0.113.5" })).toBe("geo 203.0.113.5: country ZZ");
    await writeFile(path.join(dir, "geoip.dat"), new Uint8Array());
    expect(hook.noteFor({ host: "203.0.113.5" })).toBe("geo 203.0.113.5: country ZZ");
  });
});
