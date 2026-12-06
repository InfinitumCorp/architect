/* Screenshot the running ARCHITECT dashboard (desktop + narrow) */
import { chromium } from "playwright";

const out = process.argv[2] ?? "../../.tmp/dash-before.png";
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto("http://localhost:7337/", { waitUntil: "networkidle", timeout: 30000 });
  await page.waitForTimeout(1200);
  await page.screenshot({ path: out });
  console.log("saved", out);
} finally {
  await browser.close();
}
