/**
 * Expected monochrome style values for the 2026-12 ARCHITECT restyle.
 * Infinitum neutrals from infinitumcorporation.ai are allowed. A saturated hue is not.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

const root = join(import.meta.dirname, "..");
const read = (p) => readFileSync(join(root, p), "utf8");

const expected = {
  radius: { sm: 8, md: 12, lg: 16, xl: 24, pill: 999 },
  action: "#111820",
  onAction: "#ffffff",
  darkAction: "#f3f3f3",
  darkOnAction: "#121212",
  wordmarkTracking: "-.06em",
  forbidden: ["#2454dd", "#2454DD", "#4c79f2", "#0f8a6a", "#b34040", "#b3261e", "#eef2fd", "#eef2fe"],
};

const tokens = JSON.parse(read("web/figma/tokens.json"));
const failures = [];
const fail = (msg) => failures.push(msg);

for (const [name, px] of Object.entries(expected.radius)) {
  if (tokens.radius[name] !== px) fail(`tokens.radius.${name} expected ${px}, got ${tokens.radius[name]}`);
}
if (tokens.color.light.action.toLowerCase() !== expected.action) fail("light action token");
if (tokens.color.light.onAction.toLowerCase() !== expected.onAction) fail("light onAction token");
if (tokens.color.dark.action.toLowerCase() !== expected.darkAction) fail("dark action token");
if (tokens.color.dark.onAction.toLowerCase() !== expected.darkOnAction) fail("dark onAction token");
if (tokens.wordmark.tracking !== -0.06) fail("wordmark tracking");

const styled = [
  "web/index.html",
  "web/i18n/i18n.css",
  "web/cid-return.html",
  "web/privacy.html",
  "web/cumulus-bar.js",
  "desktop/signin.html",
  "desktop/main.cjs",
  "extension/src/shell.css",
  "extension/src/panel.html",
  "extension/src/options.html",
  "extension/src/i18n/i18n.css",
  "android/src/com/infinitum/architect/MainActivity.java",
  "android/src/com/infinitum/architect/Ads.java",
];

const html = read("web/index.html");
for (const [name, px] of Object.entries(expected.radius)) {
  const needle = name === "pill" ? `--radius-pill:${px}px` : `--radius-${name}:${px}px`;
  if (!html.includes(needle)) fail(`index.html missing ${needle}`);
}
if (!html.includes("--action:#111820") || !html.includes("--on-action:#ffffff")) fail("index.html missing greyscale action tokens");
if (!html.includes("--action:#f3f3f3") || !html.includes("--on-action:#121212")) fail("index.html missing dark action tokens");
if (!html.includes("letter-spacing:-.06em")) fail("index.html wordmark tracking");

for (const file of styled) {
  const text = read(file);
  for (const hex of expected.forbidden) {
    if (text.toLowerCase().includes(hex.toLowerCase())) fail(`${file} still contains ${hex}`);
  }
}

/** Channel spread. Infinitum ink (#111820) is 15; a real hue such as #2454DD is far wider. */
function chroma(hex) {
  const n = hex.length === 3 ? hex.split("").map((c) => c + c).join("") : hex;
  const channels = [0, 2, 4].map((i) => parseInt(n.slice(i, i + 2), 16));
  return Math.max(...channels) - Math.min(...channels);
}

const hueFiles = styled.filter((f) => !f.endsWith(".java") && !f.endsWith(".cjs"));
for (const file of hueFiles) {
  const text = read(file);
  for (const match of text.matchAll(/#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})\b/g)) {
    const spread = chroma(match[1]);
    if (spread > 40) fail(`${file} hue ${match[0]} (channel spread ${spread})`);
  }
}

const java = read("android/src/com/infinitum/architect/MainActivity.java");
if (!java.includes("setCornerRadius(dp(18))")) fail("Android buttons should be 18dp");
if (!java.includes("setLetterSpacing(-0.06f)")) fail("Android wordmark tracking");
if (!java.includes("setTextSize(30") && !java.includes(', 30, false)')) fail("Android wordmark 30sp");
if (!java.includes("setCornerRadius(dp(14))")) fail("Android server field 14dp");
if (!java.includes("setStroke(dp(1), LINE)")) fail("Android server field grey stroke");
const ads = read("android/src/com/infinitum/architect/Ads.java");
if (!ads.includes('Color.parseColor("#eceff3")')) fail("Ads banner background");
if (!read("web/i18n/i18n.css").includes("border-radius: 8px")) fail("i18n radius");
if (!read("desktop/main.cjs").includes('backgroundColor: "#f6f7f8"')) fail("desktop window background");

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("web style tokens match the monochrome redesign");
