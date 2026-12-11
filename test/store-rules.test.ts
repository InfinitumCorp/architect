// Store launch rules (STORE-LAUNCH-RULES.md, William 2026-12-03), section 0 and section 1:
// no Amazon Cognito sign-in anywhere in the shipped sign-in surfaces, and no app-local Google or Apple
// SDK login. Sign-in stays Cumulus ID; Google and Apple are reached only inside Cumulus ID.
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = join(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (/(^|[\\/])(node_modules|dist|build|\.git|\.gradle)([\\/]|$)/.test(full)) continue;
    if (statSync(full).isDirectory()) walk(full, out);
    else out.push(full);
  }
  return out;
}

// Every file that can put a sign-in choice in front of a person.
const SIGN_IN_SURFACES = [
  "web/index.html",
  "web/cumulus-bar.js",
  "web/billing.js",
  "web/cid-return.html",
  "web/account",
  "desktop/main.cjs",
  "desktop/signin.html",
  "android/src",
  "android/AndroidManifest.xml",
  "android/res",
  "src",
  "extension/src",
];

function surfaceFiles(): string[] {
  const files: string[] = [];
  for (const entry of SIGN_IN_SURFACES) {
    const full = join(ROOT, entry);
    try {
      if (statSync(full).isDirectory()) walk(full, files);
      else files.push(full);
    } catch {
      /* surface not present in this checkout */
    }
  }
  return files.filter((f) => /\.(html|js|cjs|mjs|ts|tsx|java|kt|xml)$/.test(f) && !/\.test\.ts$/.test(f));
}

describe("store rules: Cognito is not offered", () => {
  it("no sign-in surface names Amazon Cognito or its hosted UI", () => {
    const hits: string[] = [];
    for (const f of surfaceFiles()) {
      const text = readFileSync(f, "utf8");
      if (/cognito/i.test(text)) hits.push(relative(ROOT, f));
    }
    // The server still rejects Cognito-issued tokens by issuer; those rejection tests live in test/*.test.ts only.
    expect(hits).toEqual([]);
  });

  it("the Android build declares no Cognito or app-local Google/Apple sign-in SDK", () => {
    const gradle = readFileSync(join(ROOT, "android/build.gradle.kts"), "utf8");
    expect(gradle).not.toMatch(/cognito|amplify/i);
    expect(gradle).not.toMatch(/play-services-auth|sign-in-with-apple|com\.google\.android\.gms:play-services-auth/);
  });

  it("apps do not ship their own Google or Apple sign-in SDK", () => {
    const sdkMarkers = [/accounts\.google\.com\/gsi/, /appleid\.apple\.com\/auth\/authorize/, /GoogleSignIn/, /AppleAuthenticationButton/];
    const hits: string[] = [];
    for (const f of surfaceFiles()) {
      const text = readFileSync(f, "utf8");
      if (sdkMarkers.some((re) => re.test(text))) hits.push(relative(ROOT, f));
    }
    expect(hits).toEqual([]);
  });

  it("the sign-in copy offers Cumulus ID with Google and Apple inside it, not as separate SDK buttons", () => {
    const web = readFileSync(join(ROOT, "web/index.html"), "utf8");
    expect(web).toContain("Use your Cumulus ID, Google or Apple account");
    const main = readFileSync(join(ROOT, "desktop/main.cjs"), "utf8");
    expect(main).toContain("Sign in with Cumulus ID");
    expect(main).toContain("Create a Cumulus ID");
  });
});
