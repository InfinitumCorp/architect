/* Verify the ODIN restyle took effect: computed styles on key elements. */
import { chromium } from "playwright";

const browser = await chromium.launch({ executablePath: "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" });
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto("http://localhost:7337/", { waitUntil: "domcontentloaded", timeout: 30000 });
  const checks = await page.evaluate(() => {
    const gs = (sel, prop) => {
      const el = document.querySelector(sel);
      return el ? getComputedStyle(el)[prop] : "(absent)";
    };
    return {
      "body bg": getComputedStyle(document.body).backgroundColor,
      ".box radius": gs(".box", "borderRadius"),
      ".box shadow": gs(".box", "boxShadow").slice(0, 60),
      "button base radius": (() => {
        const b = [...document.querySelectorAll(".send, button")][0];
        return b ? `${getComputedStyle(b).borderRadius} (${b.className || "button"})` : "(no buttons)";
      })(),
      ".bar seam": gs(".bar", "boxShadow"),
      ".session radius": gs(".session", "borderRadius"),
      ":root accent": getComputedStyle(document.documentElement).getPropertyValue("--accent").trim(),
      ":root ink": getComputedStyle(document.documentElement).getPropertyValue("--ink").trim(),
      ":root deck": getComputedStyle(document.documentElement).getPropertyValue("--deck").trim(),
    };
  });
  for (const [k, v] of Object.entries(checks)) console.log(`${k}: ${v}`);
} finally {
  await browser.close();
}
