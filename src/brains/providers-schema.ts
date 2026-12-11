/**
 * AI_PROVIDERS_JSON / AI_PROVIDERS_FILE: add any LLM by configuration alone.
 * Entries name the env var that holds the key (apiKeyEnv); a literal key is rejected and never logged.
 */
import { readFileSync } from "node:fs";
import { z } from "zod";

const ENV_NAME = /^[A-Z_][A-Z0-9_]*$/;
/** Headers that carry credentials: they must not be set in the JSON. */
const SECRET_HEADER = /^(authorization|x-api-key|api-key|x-goog-api-key|proxy-authorization)$/i;
const SECRET_VALUE = /^(bearer\s+\S+|sk-\S+|sk_\S+|AIza\S+|gsk_\S+|xai-\S+)$/;

const Models = z.union([z.literal("auto"), z.array(z.string().min(1)).min(1)]);

export const ProviderEntrySchema = z
  .object({
    name: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/i, "name: letters, digits, . _ -"),
    kind: z.enum(["openai", "anthropic", "gemini"]),
    baseUrl: z.string().url().optional(),
    apiKeyEnv: z.string().regex(ENV_NAME, "apiKeyEnv must be the NAME of an env var, not a key").optional(),
    smart: Models.optional(),
    fast: Models.optional(),
    priority: z.number().finite().optional(),
    headers: z.record(z.string(), z.string()).optional(),
    enabled: z.boolean().optional(),
    vision: z.boolean().optional(),
    cost: z.number().nonnegative().optional(),
  })
  .strict()
  .superRefine((e, ctx) => {
    if (e.kind !== "gemini" && !e.baseUrl) ctx.addIssue({ code: "custom", path: ["baseUrl"], message: "baseUrl is required" });
    if (e.kind !== "openai" && !e.apiKeyEnv) ctx.addIssue({ code: "custom", path: ["apiKeyEnv"], message: "apiKeyEnv is required" });
    for (const [k, v] of Object.entries(e.headers ?? {})) {
      if (SECRET_HEADER.test(k) || SECRET_VALUE.test(v.trim())) {
        ctx.addIssue({ code: "custom", path: ["headers", k], message: "credentials do not belong in headers; use apiKeyEnv" });
      }
    }
  });
export type ProviderEntry = z.infer<typeof ProviderEntrySchema>;

/** Keys that mean someone pasted a secret into the JSON: say so by name, never echo the value. */
const LITERAL_KEY_FIELDS = /^(api_?key|key|token|secret|password|authorization|bearer)$/i;

export interface ParsedProviders {
  entries: ProviderEntry[];
  warnings: string[];
}

/** Validate a raw JSON value. A bad entry becomes one warning (field names only); the rest still load. */
export function parseProviders(raw: unknown, source = "AI_PROVIDERS_JSON"): ParsedProviders {
  const out: ParsedProviders = { entries: [], warnings: [] };
  if (!Array.isArray(raw)) {
    out.warnings.push(`${source}: expected a JSON array of providers; ignored`);
    return out;
  }
  raw.forEach((item, i) => {
    const label = `${source}[${i}]${item && typeof item === "object" && typeof (item as { name?: unknown }).name === "string" ? ` (${(item as { name: string }).name})` : ""}`;
    if (item && typeof item === "object") {
      const bad = Object.keys(item).find((k) => LITERAL_KEY_FIELDS.test(k));
      if (bad) return void out.warnings.push(`${label}: field "${bad}" looks like a literal key; use apiKeyEnv with an env var name. Skipped`);
    }
    const r = ProviderEntrySchema.safeParse(item);
    if (!r.success) {
      return void out.warnings.push(`${label}: ${r.error.issues.map((x) => `${x.path.join(".") || "(entry)"}: ${x.message}`).join("; ")}. Skipped`);
    }
    if (r.data.enabled === false) return;
    if (out.entries.some((e) => e.name === r.data.name)) return void out.warnings.push(`${label}: duplicate name. Skipped`);
    out.entries.push(r.data);
  });
  return out;
}

/** Read AI_PROVIDERS_JSON and the file named by AI_PROVIDERS_FILE (both optional, entries are merged). */
export function loadProviders(env: Record<string, string | undefined>): ParsedProviders {
  const all: ParsedProviders = { entries: [], warnings: [] };
  const take = (text: string | undefined, source: string) => {
    if (!text?.trim()) return;
    try {
      const p = parseProviders(JSON.parse(text), source);
      for (const e of p.entries) if (!all.entries.some((x) => x.name === e.name)) all.entries.push(e);
      all.warnings.push(...p.warnings);
    } catch {
      all.warnings.push(`${source}: not valid JSON; ignored`);
    }
  };
  take(env.AI_PROVIDERS_JSON, "AI_PROVIDERS_JSON");
  if (env.AI_PROVIDERS_FILE) {
    let text: string | undefined;
    try {
      text = readFileSync(env.AI_PROVIDERS_FILE, "utf8");
    } catch {
      all.warnings.push("AI_PROVIDERS_FILE: could not read the file; ignored");
    }
    take(text, "AI_PROVIDERS_FILE");
  }
  return all;
}
