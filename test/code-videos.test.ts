import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ImageError } from "../src/code-images.js";
import { generateProjectVideo, MAX_VIDEO_SECONDS, validateVideoRequest, videoConfig, videoStem } from "../src/code-videos.js";

const MP4 = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 9, 8, 7]);
const env = { ARCHITECT_VIDEO_ENDPOINT: "https://video.example/v1/", ARCHITECT_VIDEO_MODEL: "vid-1", ARCHITECT_VIDEO_KEY: "k-video" } as NodeJS.ProcessEnv;

let dir: string;
beforeAll(async () => { dir = await mkdtemp(path.join(tmpdir(), "code-videos-")); });
afterAll(async () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));

function fakeFetch(respond: (url: string) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return respond(String(url));
  }) as typeof fetch;
  return { impl, calls };
}

describe("video generation config", () => {
  it("stays idle until both the endpoint and the model are set", () => {
    expect(videoConfig({} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(videoConfig({ ARCHITECT_VIDEO_ENDPOINT: "https://x.example" } as NodeJS.ProcessEnv)).toBeUndefined();
    expect(videoConfig(env)).toEqual({ endpoint: "https://video.example/v1", model: "vid-1", key: "k-video" });
  });

  it("refuses to generate when nothing is configured, without any network call", async () => {
    const f = fakeFetch(() => new Response("{}"));
    await expect(generateProjectVideo(dir, { prompt: "a fox runs" }, { env: {} as NodeJS.ProcessEnv, fetchImpl: f.impl }))
      .rejects.toMatchObject({ status: 503 });
    expect(f.calls).toHaveLength(0);
  });
});

describe("video request validation", () => {
  it("requires a prompt, caps its length, limits sizes and whole seconds", () => {
    expect(() => validateVideoRequest({})).toThrow(ImageError);
    expect(() => validateVideoRequest({ prompt: "  " })).toThrow(ImageError);
    expect(() => validateVideoRequest({ prompt: "x".repeat(4001) })).toThrow(/longer/);
    expect(() => validateVideoRequest({ prompt: "ok", size: "4k" })).toThrow(/size must be/);
    expect(() => validateVideoRequest({ prompt: "ok", seconds: 0 })).toThrow(/seconds must be/);
    expect(() => validateVideoRequest({ prompt: "ok", seconds: MAX_VIDEO_SECONDS + 1 })).toThrow(/seconds must be/);
    expect(() => validateVideoRequest({ prompt: "ok", seconds: 2.5 })).toThrow(/seconds must be/);
    expect(validateVideoRequest({ prompt: " ok " })).toEqual({ prompt: "ok", size: "720p", seconds: 5 });
  });

  it("makes safe file stems from prompts", () => {
    expect(videoStem("A Fox/../../etc passwd!!")).toBe("a-fox-etc-passwd");
    expect(videoStem("???")).toBe("video");
  });
});

describe("generating a video", () => {
  it("posts to the configured endpoint and saves inline MP4 bytes under .architect/videos", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: MP4.toString("base64") }] }), { status: 200 }));
    const out = await generateProjectVideo(dir, { prompt: "A red fox, slow pan", size: "1080p", seconds: 8 }, {
      env, fetchImpl: f.impl, now: new Date("2026-12-03T05:06:07.000Z"),
    });
    expect(out).toEqual({
      path: ".architect/videos/20261203-050607-a-red-fox-slow-pan.mp4",
      bytes: MP4.length, model: "vid-1", size: "1080p", seconds: 8,
    });
    expect(f.calls[0]!.url).toBe("https://video.example/v1/videos/generations");
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe("Bearer k-video");
    expect(JSON.parse(String(f.calls[0]!.init.body))).toMatchObject({ model: "vid-1", size: "1080p", seconds: 8, n: 1 });
    expect(await readFile(path.join(dir, out.path))).toEqual(MP4);
    expect(await readdir(path.join(dir, ".architect", "videos"))).toContain(path.basename(out.path));
  });

  it("downloads a provider URL over https and keeps only the bytes", async () => {
    const f = fakeFetch((url) => url.startsWith("https://cdn.example")
      ? new Response(MP4, { status: 200, headers: { "content-length": String(MP4.length) } })
      : new Response(JSON.stringify({ data: [{ url: "https://cdn.example/clip.mp4" }] })));
    const out = await generateProjectVideo(dir, { prompt: "from url" }, { env, fetchImpl: f.impl });
    expect(out.bytes).toBe(MP4.length);
    expect(f.calls[1]!.url).toBe("https://cdn.example/clip.mp4");
    expect((f.calls[1]!.init as RequestInit).redirect).toBe("error");
  });

  it("refuses a provider URL that is not https", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ data: [{ url: "http://cdn.example/clip.mp4" }] })));
    await expect(generateProjectVideo(dir, { prompt: "plain" }, { env, fetchImpl: f.impl })).rejects.toMatchObject({ status: 502 });
    expect(f.calls).toHaveLength(1);
  });

  it("does not send an Authorization header when no key is configured", async () => {
    const f = fakeFetch(() => new Response(JSON.stringify({ data: [{ b64_json: MP4.toString("base64") }] })));
    await generateProjectVideo(dir, { prompt: "no key" }, { env: { ...env, ARCHITECT_VIDEO_KEY: "" } as NodeJS.ProcessEnv, fetchImpl: f.impl });
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBeUndefined();
  });

  it("reports provider failures as 502 without leaking the key", async () => {
    const http = fakeFetch(() => new Response("denied", { status: 401 }));
    const err = await generateProjectVideo(dir, { prompt: "x" }, { env, fetchImpl: http.impl }).catch((e) => e);
    expect(err).toBeInstanceOf(ImageError);
    expect(err.status).toBe(502);
    expect(err.message).not.toContain("k-video");

    const empty = fakeFetch(() => new Response(JSON.stringify({ data: [] })));
    await expect(generateProjectVideo(dir, { prompt: "x" }, { env, fetchImpl: empty.impl })).rejects.toMatchObject({ status: 502 });

    const down = fakeFetch(() => { throw new TypeError("fetch failed"); });
    await expect(generateProjectVideo(dir, { prompt: "x" }, { env, fetchImpl: down.impl })).rejects.toMatchObject({ status: 502 });
  });
});
