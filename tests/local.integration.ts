import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { get } from "node:https";
import { chromium } from "playwright";
import { resolve } from "node:path";
import { endpoint, healthPath, isLocalHealth, isDeploymentId } from "../packages/contracts/health.ts";

const expected = process.env.EXPECTED_ID;
assert.ok(isDeploymentId(expected), "Set EXPECTED_ID to the ID from the first local startup");
const offline = process.env.OFFLINE === "1";
const ca = readFileSync(process.env.TEST_CA ?? ".local/cert.pem");
function health(trust?: Buffer) {
  return new Promise<unknown>((resolve, reject) => {
    get(endpoint + healthPath, { ca: trust, agent: false }, response => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", chunk => body += chunk);
      response.on("error", reject);
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error("HTTP " + response.statusCode));
        try { resolve(JSON.parse(body)); } catch (error) { reject(error); }
      });
    }).on("error", reject);
  });
}

test("the public health endpoint requires trusted TLS and returns the local deployment", async () => {
  if (offline) return assert.rejects(health(ca), { code: "ECONNREFUSED" });
  await assert.rejects(health(Buffer.alloc(0)), /self.signed|unable to verify/i);
  const result = await health(ca);
  assert.ok(isLocalHealth(result));
  assert.equal(result.deploymentId, expected);
});

test("Chrome checks the saved deployment over TLS without fallback", async (t) => {
  const extension = resolve("dist/extension");
  const browser = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  t.after(() => browser.close());
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
  const page = await browser.newPage();
  const urls: string[] = [];
  page.on("request", request => {
    if (request.url().startsWith("http")) urls.push(request.url());
  });
  await page.goto(new URL("/panel.html", worker.url()).href);
  await page.getByLabel("Идентификатор развёртывания").fill(expected);
  await page.getByRole("button", { name: "Проверить подключение" }).click();
  const unavailable = offline || process.env.UNTRUSTED === "1";
  await page.getByText(unavailable ? /Сервер недоступен/ : /Подключено/).waitFor();
  assert.deepEqual(urls, [endpoint + healthPath]);
});
