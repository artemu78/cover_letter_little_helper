import type { TestContext } from "node:test";
import { resolve } from "node:path";
import { chromium } from "playwright";

export async function launchExtension(t: TestContext, profile = "", args: string[] = []) {
  const extension = resolve("dist/extension");
  const browser = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    args: [...args,`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  t.after(() => browser.close());
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
  return { browser, panelUrl: new URL("/panel.html", worker.url()).href };
}
