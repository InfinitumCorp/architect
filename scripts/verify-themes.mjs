/* Verify light + dark console variants: tokens, toggle, persistence. */
import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto("http://localhost:7337/", { waitUntil: "domcontentloaded", timeout: 30000 });
  await page.waitForTimeout(800);

  const state = () =>
    page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      bodyBg: getComputedStyle(document.body).backgroundColor,
      text: getComputedStyle(document.body).color,
      btn: Boolean(document.getElementById("theme-btn")),
      boxBg: (() => { const b = document.querySelector(".box"); return b ? getComputedStyle(b).backgroundColor : "-"; })(),
    }));

  const light = await state();
  console.log("light:", JSON.stringify(light));
  await page.screenshot({ path: "../../.tmp/theme-light.png" });

  await page.evaluate(() => window.__architectThemeToggle());
  await page.waitForTimeout(150);
  const dark = await state();
  console.log("dark :", JSON.stringify(dark));
  await page.screenshot({ path: "../../.tmp/theme-dark.png" });

  // Persistence across reload
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(600);
  const persisted = await page.evaluate(() => document.documentElement.dataset.theme);
  console.log("after reload:", persisted, persisted === "dark" ? "(persisted ✓)" : "(NOT persisted ✗)");

  // Reset to system-follow by removing the override? (leave stored value; note it)
  if (!dark.btn) console.log("WARN: toggle button missing");
} finally {
  await browser.close();
}
