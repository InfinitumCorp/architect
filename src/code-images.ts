/**
 * Image generation for the Coding IDE (Grok's Imagine, inside ARCHITECT).
 *
 * Provider-agnostic and idle by default: it calls an OpenAI-compatible
 * `/images/generations` endpoint that the operator configures through the environment:
 *   ARCHITECT_IMAGE_ENDPOINT  base URL, e.g. https://provider.example/v1   (no default is invented)
 *   ARCHITECT_IMAGE_MODEL     model id sent to that endpoint                (required with the endpoint)
 *   ARCHITECT_IMAGE_KEY       bearer key; read from the environment only, never logged or returned
 * Until ARCHITECT_IMAGE_ENDPOINT and ARCHITECT_IMAGE_MODEL are set, generation answers 503.
 *
 * Generated PNGs are written under the project's `.architect/images/` folder with a generated
 * file name, so a prompt can never choose a path.
 */
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { staysInside } from "./fs-safe.js";

export class ImageError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export const IMAGE_SIZES = ["1024x1024", "1024x1536", "1536x1024", "auto"] as const;
export type ImageSize = (typeof IMAGE_SIZES)[number];
export const MAX_IMAGE_PROMPT = 4_000;

export interface ImageConfig { endpoint: string; model: string; key?: string }

/** Reads the operator's configuration. Returns undefined when generation is not set up. */
export function imageConfig(env: NodeJS.ProcessEnv = process.env): ImageConfig | undefined {
  const endpoint = env.ARCHITECT_IMAGE_ENDPOINT?.trim();
  const model = env.ARCHITECT_IMAGE_MODEL?.trim();
  if (!endpoint || !model) return undefined;
  return { endpoint: endpoint.replace(/\/+$/, ""), model, key: env.ARCHITECT_IMAGE_KEY?.trim() || undefined };
}

/** A file-name stem from the prompt: lowercase letters and digits, at most 40 characters. */
export function imageStem(prompt: string): string {
  const stem = prompt.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/g, "");
  return stem || "image";
}

export function validateImageRequest(input: { prompt?: unknown; size?: unknown }): { prompt: string; size: ImageSize } {
  if (typeof input.prompt !== "string" || !input.prompt.trim()) throw new ImageError(400, "prompt is required");
  if (input.prompt.length > MAX_IMAGE_PROMPT) throw new ImageError(400, `prompt is longer than ${MAX_IMAGE_PROMPT} characters`);
  const size = input.size ?? "1024x1024";
  if (typeof size !== "string" || !(IMAGE_SIZES as readonly string[]).includes(size)) {
    throw new ImageError(400, `size must be one of ${IMAGE_SIZES.join(", ")}`);
  }
  return { prompt: input.prompt.trim(), size: size as ImageSize };
}

export interface GeneratedImage { path: string; bytes: number; model: string; size: ImageSize }

/** Generates one image through the configured endpoint and saves it under `<root>/.architect/images/`. */
export async function generateProjectImage(
  root: string,
  input: { prompt?: unknown; size?: unknown },
  opts: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch; now?: Date } = {},
): Promise<GeneratedImage> {
  const { prompt, size } = validateImageRequest(input);
  const config = imageConfig(opts.env);
  if (!config) throw new ImageError(503, "image generation is not configured (set ARCHITECT_IMAGE_ENDPOINT and ARCHITECT_IMAGE_MODEL)");
  const doFetch = opts.fetchImpl ?? fetch;
  const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
  if (config.key) headers.authorization = `Bearer ${config.key}`;
  let res: Response;
  try {
    res = await doFetch(`${config.endpoint}/images/generations`, {
      method: "POST",
      headers,
      body: JSON.stringify({ model: config.model, prompt, size, n: 1, response_format: "b64_json" }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new ImageError(502, "image provider could not be reached");
  }
  if (!res.ok) throw new ImageError(502, `image provider answered HTTP ${res.status}`);
  const data = (await res.json().catch(() => null)) as { data?: Array<{ b64_json?: unknown }> } | null;
  const b64 = data?.data?.[0]?.b64_json;
  if (typeof b64 !== "string" || !b64) throw new ImageError(502, "image provider returned no image");
  const bytes = Buffer.from(b64, "base64");
  if (bytes.length === 0) throw new ImageError(502, "image provider returned an empty image");

  const now = opts.now ?? new Date();
  const stamp = now.toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-");
  const dir = path.join(root, ".architect", "images");
  if (!(await staysInside(root, dir))) throw new ImageError(409, ".architect/images leads outside the project");
  await mkdir(dir, { recursive: true });
  const file = `${stamp}-${imageStem(prompt)}.png`;
  await writeFile(path.join(dir, file), bytes);
  return { path: `.architect/images/${file}`, bytes: bytes.length, model: config.model, size };
}
