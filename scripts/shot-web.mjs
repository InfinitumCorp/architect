/* Screenshot the running ARCHITECT dashboard (desktop + narrow). */
import { chromium } from "playwright";

const out = process.argv[2] ?? "../../.tmp/dash.png";
const width = Number(process.argv[3] ?? 1440);
const height = Number(process.argv[4] ?? 900);

let browser;
for (const opts of [{ executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" }, { channel: "msedge" }, {}]) {
  try {
    browser = await chromium.launch(opts);
    break;
  } catch (err) {
    console.error(`launch ${opts.channel ?? opts.executablePath ?? "bundled"} failed: ${err.message.split("\n")[0]}`);
  }
}
if (!browser) {
  console.error("no browser available");
  process.exit(1);
}
try {
  const page = await browser.newPage({ viewport: { width, height } });
  await page.goto("http://localhost:7337/", { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: out });
  console.log("saved", out);
} finally {
  await browser.close();
}
