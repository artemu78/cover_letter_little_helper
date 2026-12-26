import type { TestContext } from "node:test";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { chromium } from "playwright";
import { buildExtension } from "../scripts/extension.ts";

export async function launchExtension(t: TestContext, profile = "", args: string[] = [], granted: string[] = [], sentryDsn?: string) {
  let extension = resolve(process.env.npm_lifecycle_event === "test" ? "dist/test-extension" : "dist/extension");
  let copy: string | undefined;
  let browser: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      if (copy) await rm(copy, { recursive: true, force: true });
    }
  });
  if (granted.length || sentryDsn) {
    // Pregrant only the simulated hosts in a disposable copy of the packaged extension.
    copy = await mkdtemp(tmpdir() + "/helper-");
    if (sentryDsn) await buildExtension(copy, sentryDsn);
    else await cp(extension, copy, { recursive: true });
    extension = copy;
    const manifest = JSON.parse(await readFile(copy + "/manifest.json", "utf8"));
    manifest.host_permissions.push(...granted.map(origin => origin + "/*"));
    await writeFile(copy + "/manifest.json", JSON.stringify(manifest));
  }
  browser = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    args: [...args,`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
  return { browser, panelUrl: new URL("/panel.html", worker.url()).href };
}
