/**
 * Settings from the current folder's `.env`. That file can come with a cloned repo, so it is read as
 * untrusted: it may configure Architect and its model providers, but it may not switch a protection off,
 * grant anyone access, name a program to run, set variables that change how child programs behave
 * (NODE_OPTIONS, GIT_SSH_COMMAND, …), or choose where a key from your own environment is sent.
 * The real environment always wins.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import util from "node:util";
import { HOOK_TRUST_ENV } from "./project-hooks.js";

/** Variable families Architect and its providers read. Anything else is left out. */
const APP = /^(ARCHITECT|OMNIROUTE|ANTHROPIC|GEMINI|GOOGLE|GROQ|CLOUDFLARE|AI|SUPABASE|OPENCLAW|CONJURE|LANGFUSE|EXA|MIXPANEL|INF512|INFINITUM|LBRNTH|HRVST|CID)_|^(MIXPANEL|LANGFUSE|PORT|REVENUE_URL)$/;
/** Keys for providers added by configuration can have any name of this shape. */
const SECRET = /_(KEY|TOKEN|SECRET)$/;
/** Never taken, whatever their ending. */
const PROCESS = /^(NODE|NPM|LD|DYLD|GIT|BASH|PYTHON|SSH)_/;

/** Settings that loosen a protection, grant access or name a program. */
const OWN_ENV_ONLY = new Set<string>([
  ...HOOK_TRUST_ENV,
  "ARCHITECT_EXECPOLICY",
  "ARCHITECT_OPEN_NETWORK",
  "ARCHITECT_CID_OWNERS",
  "CID_ISSUER",
  "ARCHITECT_EVAL_PYTHON",
  "ARCHITECT_MARKITDOWN",
  "ARCHITECT_GARAK_ARGS",
  "ARCHITECT_GARAK_HOSTS",
  "ARCHITECT_GARAK_PASS_ENV",
]);

/** Where requests go, and the keys that go with them. */
const DESTINATIONS: Record<string, string[]> = {
  OMNIROUTE_URL: ["OMNIROUTE_API_KEY"],
  ARCHITECT_OPENAI_BASE_URL: ["ARCHITECT_OPENAI_API_KEY"],
  ARCHITECT_URL: ["ARCHITECT_API_TOKEN", "ARCHITECT_TOKEN"],
  ARCHITECT_IMAGE_ENDPOINT: ["ARCHITECT_IMAGE_KEY"],
  ARCHITECT_VIDEO_ENDPOINT: ["ARCHITECT_VIDEO_KEY"],
  SUPABASE_URL: ["SUPABASE_SERVICE_ROLE_KEY"],
  CONJURE_URL: ["CONJURE_PRODUCT_KEY"],
  OPENCLAW_GATEWAY_URL: ["OPENCLAW_GATEWAY_TOKEN"],
  LANGFUSE_BASE_URL: ["LANGFUSE_SECRET_KEY"],
};

/** Provider lists name the variable that holds each key, so they can point any key anywhere. */
const PROVIDER_LISTS = ["AI_PROVIDERS_JSON", "AI_PROVIDERS_FILE", "ARCHITECT_MODELS_FILE"];

function refused(key: string, value: string, env: NodeJS.ProcessEnv, own: string[], dir: string): boolean {
  if (OWN_ENV_ONLY.has(key)) return true;
  // A .env may tighten the sandbox, not loosen it.
  if (key === "ARCHITECT_SANDBOX") return value.toLowerCase() !== "required";
  const product = /^(ARCHITECT_PRODUCT_.+)_URL$/.exec(key);
  const keys = product ? [`${product[1]}_TOKEN`] : DESTINATIONS[key];
  if (keys?.some((k) => own.includes(k))) return true;
  if (!PROVIDER_LISTS.includes(key)) return false;
  let text = value;
  if (key !== "AI_PROVIDERS_JSON") {
    try {
      text = readFileSync(path.resolve(dir, value), "utf8");
    } catch {
      return false;
    }
  }
  return own.some((k) => SECRET.test(k) && env[k] && text.includes(k));
}

/** Adds the folder's `.env` to `env`. Returns the names (never values) of settings that were refused. */
export function loadFolderEnv(dir = process.cwd(), env: NodeJS.ProcessEnv = process.env): string[] {
  let parsed: Record<string, string | undefined>;
  try {
    parsed = util.parseEnv(readFileSync(path.join(dir, ".env"), "utf8"));
  } catch {
    return []; // no .env
  }
  const own = Object.keys(env).filter((k) => env[k] !== undefined);
  const ignored: string[] = [];
  for (const [key, value] of Object.entries(parsed)) {
    if (value === undefined || own.includes(key)) continue;
    const known = /^[A-Z][A-Z0-9_]*$/.test(key) && !PROCESS.test(key) && (APP.test(key) || SECRET.test(key));
    if (!known || refused(key, value, env, own, dir)) ignored.push(key);
    else env[key] = value;
  }
  return ignored;
}
