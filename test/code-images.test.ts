import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { generateProjectImage, imageConfig, imageStem, ImageError, validateImageRequest } from "../src/code-images.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const env = { ARCHITECT_IMAGE_ENDPOINT: "https://images.example/v1/", ARCHITECT_IMAGE_MODEL: "img-1", ARCHITECT_IMAGE_KEY: "k-test" } as NodeJS.ProcessEnv;

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "code-images-")); });
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function fakeFetch(respond: () => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond();
  }) as typeof fetch;
  return { impl, calls };
}

describe("image generation config", () => {
  it("stays idle until both the endpoint and the model are set, and trims the trailing slash", () => {
    expect(imageConfig({} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(imageConfig({ ARCHITECT_IMAGE_ENDPOINT: "https://x.example" } as NodeJS.ProcessEnv)).toBeUndefined();
    expect(imageConfig(env)).toEqual({ endpoint: "https://images.example/v1", model: "img-1", key: "k-test" });
  });

  it("refuses to generate when nothing is configured, without calling any network", async () => {
    const f = fakeFetch(() => new Response("{}"));
    await expect(generateProjectImage(dir, { prompt: "a fox" }, { env: {} as NodeJS.ProcessEnv, fetchImpl: f.impl }))
      .rejects.toMatchObject({ status: 503 });
    expect(f.calls).toHaveLength(0);
  });
});

describe("image request validation", () => {
  it("requires a prompt, caps its length and limits sizes", () => {
    expect(() => validateImageRequest({})).toThrow(ImageError);
    expect(() => validateImageRequest({ prompt: "   " })).toThrow(ImageError);
    expect(() => validateImageRequest({ prompt: "x".repeat(4001) })).toThrow(/longer/);
    expect(() => validateImageRequest({ prompt: "ok", size: "9x9" })).toThrow(/size must be/);
    expect(validateImageRequest({ prompt: " ok " })).toEqual({ prompt: "ok", size: "1024x1024" });
  });

  it("makes safe file stems from prompts", () => {
    expect(imageStem("A Fox/../../etc passwd!!")).toBe("a-fox-etc-passwd");
    expect(imageStem("!!!")).toBe("image");
  });
});

describe("generating an image", () => {
  it("posts to the configured endpoint with the bearer key and saves the PNG under .architect/images", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: PNG.toString("base64") }] }), { status: 200 }));
    const out = await generateProjectImage(dir, { prompt: "A red fox, flat style", size: "1024x1536" }, {
      env, fetchImpl: f.impl, now: new Date("2026-12-03T05:06:07.000Z"),
    });
    expect(out).toEqual({ path: ".architect/images/20261203-050607-a-red-fox-flat-style.png", bytes: PNG.length, model: "img-1", size: "1024x1536" });
    expect(f.calls[0]!.url).toBe("https://images.example/v1/images/generations");
    const headers = f.calls[0]!.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer k-test");
    const sent = JSON.parse(String(f.calls[0]!.init.body));
    expect(sent).toMatchObject({ model: "img-1", size: "1024x1536", n: 1, response_format: "b64_json" });
    expect(await readFile(path.join(dir, out.path))).toEqual(PNG);
    expect(await readdir(path.join(dir, ".architect", "images"))).toContain(path.basename(out.path));
  });

  it("does not send an Authorization header when no key is configured", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: PNG.toString("base64") }] })));
    await generateProjectImage(dir, { prompt: "no key" }, { env: { ...env, ARCHITECT_IMAGE_KEY: "" } as NodeJS.ProcessEnv, fetchImpl: f.impl });
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("reports provider failures as 502 without leaking the key", async () => {
    const http = fakeFetch(() => new Response("denied", { status: 401 }));
    const err = await generateProjectImage(dir, { prompt: "x" }, { env, fetchImpl: http.impl }).catch((e) => e);
    expect(err).toBeInstanceOf(ImageError);
    expect(err.status).toBe(502);
    expect(err.message).not.toContain("k-test");

    const empty = fakeFetch(() => new Response(JSON.stringify({ data: [] })));
    await expect(generateProjectImage(dir, { prompt: "x" }, { env, fetchImpl: empty.impl })).rejects.toMatchObject({ status: 502 });

    const down = fakeFetch(() => { throw new TypeError("fetch failed"); });
    await expect(generateProjectImage(dir, { prompt: "x" }, { env, fetchImpl: down.impl })).rejects.toMatchObject({ status: 502 });
  });
});
