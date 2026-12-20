/**
 * Video generation for the Coding IDE (Grok Imagine video, inside ARCHITECT).
 *
 * Provider-agnostic and idle by default, like image generation (code-images.ts). It calls an
 * OpenAI-style `/videos/generations` endpoint that the operator configures through the environment:
 *   ARCHITECT_VIDEO_ENDPOINT  base URL, e.g. https://provider.example/v1   (no default is invented)
 *   ARCHITECT_VIDEO_MODEL     model id sent to that endpoint               (required with the endpoint)
 *   ARCHITECT_VIDEO_KEY       bearer key; read from the environment only, never logged or returned
 * Until ARCHITECT_VIDEO_ENDPOINT and ARCHITECT_VIDEO_MODEL are set, generation answers 503.
 *
 * The provider may answer with the MP4 inline (`b64_json`) or with an `url`. A URL is fetched only
 * over https, with a timeout and a size cap, and only its bytes are kept. Files are written under
 * the project's `.architect/videos/` folder with a generated name, so a prompt never chooses a path.
 */
import { readCapped } from "./read-capped.js";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { staysInside } from "./fs-safe.js";
import { ImageError } from "./code-images.js";


export const VIDEO_SIZES = ["480p", "720p", "1080p"] as const;
export type VideoSize = (typeof VIDEO_SIZES)[number];
export const MAX_VIDEO_PROMPT = 4_000;
export const MIN_VIDEO_SECONDS = 1;
export const MAX_VIDEO_SECONDS = 15;
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

export interface VideoConfig { endpoint: string; model: string; key?: string }

/** Reads the operator's configuration. Returns undefined when generation is not set up. */
export function videoConfig(env: NodeJS.ProcessEnv = process.env): VideoConfig | undefined {
  const endpoint = env.ARCHITECT_VIDEO_ENDPOINT?.trim();
  const model = env.ARCHITECT_VIDEO_MODEL?.trim();
  if (!endpoint || !model) return undefined;
  return { endpoint: endpoint.replace(/\/+$/, ""), model, key: env.ARCHITECT_VIDEO_KEY?.trim() || undefined };
}

/** A file-name stem from the prompt: lowercase letters and digits, at most 40 characters. */
export function videoStem(prompt: string): string {
  const stem = prompt.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
  return stem || "video";
}

export function validateVideoRequest(input: { prompt?: unknown; size?: unknown; seconds?: unknown }): {
  prompt: string; size: VideoSize; seconds: number;
} {
  if (typeof input.prompt !== "string" || !input.prompt.trim()) throw new ImageError(400, "prompt is required");
  if (input.prompt.length > MAX_VIDEO_PROMPT) throw new ImageError(400, `prompt is longer than ${MAX_VIDEO_PROMPT} characters`);
  const size = input.size ?? "720p";
  if (typeof size !== "string" || !(VIDEO_SIZES as readonly string[]).includes(size)) {
    throw new ImageError(400, `size must be one of ${VIDEO_SIZES.join(", ")}`);
  }
  const seconds = input.seconds ?? 5;
  if (typeof seconds !== "number" || !Number.isInteger(seconds) || seconds < MIN_VIDEO_SECONDS || seconds > MAX_VIDEO_SECONDS) {
    throw new ImageError(400, `seconds must be a whole number from ${MIN_VIDEO_SECONDS} to ${MAX_VIDEO_SECONDS}`);
  }
  return { prompt: input.prompt.trim(), size: size as VideoSize, seconds };
}

export interface GeneratedVideo { path: string; bytes: number; model: string; size: VideoSize; seconds: number }

/** Reads the MP4 the provider points at. https only, timed out, and capped in size. */
async function fetchVideoUrl(doFetch: typeof fetch, raw: string): Promise<Buffer> {
  let url: URL;
  try { url = new URL(raw); } catch { throw new ImageError(502, "video provider returned an invalid video URL"); }
  if (url.protocol !== "https:") throw new ImageError(502, "video provider returned a video URL that is not https");
  let res: Response;
  try {
    res = await doFetch(url.toString(), { signal: AbortSignal.timeout(180_000), redirect: "error" });
  } catch {
    throw new ImageError(502, "video file could not be downloaded");
  }
  if (!res.ok) throw new ImageError(502, `video download answered HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length") ?? "0");
  if (declared > MAX_VIDEO_BYTES) throw new ImageError(502, "video file is larger than 100 MB");
  // The declared length can be missing or wrong: stop downloading at the limit.
  const { bytes, truncated } = await readCapped(res, MAX_VIDEO_BYTES);
  if (truncated) throw new ImageError(502, "video file is larger than 100 MB");
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Generates one video through the configured endpoint and saves it under `<root>/.architect/videos/`. */
export async function generateProjectVideo(
  root: string,
  input: { prompt?: unknown; size?: unknown; seconds?: unknown },
  opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<GeneratedVideo> {
  const { prompt, size, seconds } = validateVideoRequest(input);
  const config = videoConfig(opts.env);
  if (!config) throw new ImageError(503, "video generation is not configured (set ARCHITECT_VIDEO_ENDPOINT and ARCHITECT_VIDEO_MODEL)");
  const doFetch = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (config.key) headers.authorization = `Bearer ${config.key}`;
  let res: Response;
  try {
    res = await doFetch(`${config.endpoint}/videos/generations`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: config.model, prompt, size, seconds, n: 1, response_format: "b64_json" }),
      signal: AbortSignal.timeout(300_000),
    });
  } catch {
    throw new ImageError(502, "video provider could not be reached");
  }
  if (!res.ok) throw new ImageError(502, `video provider answered HTTP ${res.status}`);
  const data = (await res.json().catch(() => null)) as { data?: Array<{ b64_json?: unknown; url?: unknown }> } | null;
  const item = data?.data?.[0];
  let bytes: Buffer;
  if (typeof item?.b64_json === "string" && item.b64_json) {
    bytes = Buffer.from(item.b64_json, "base64");
    if (bytes.length > MAX_VIDEO_BYTES) throw new ImageError(502, "video file is larger than 100 MB");
  } else if (typeof item?.url === "string" && item.url) {
    bytes = await fetchVideoUrl(doFetch, item.url);
  } else {
    throw new ImageError(502, "video provider returned no video");
  }
  if (bytes.length === 0) throw new ImageError(502, "video provider returned an empty video");

  const now = opts.now ?? new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  const dir = path.join(root, ".architect", "videos");
  if (!(await staysInside(root, dir))) throw new ImageError(409, ".architect/videos leads outside the project");
  await mkdir(dir, { recursive: true });
  const file = `${stamp}-${videoStem(prompt)}.mp4`;
  await writeFile(path.join(dir, file), bytes);
  return { path: `.architect/videos/${file}`, bytes: bytes.length, model: config.model, size, seconds };
}
