import assert from "node:assert/strict";
import { test } from "node:test";
import { resolve } from "node:path";
import { chromium } from "playwright";

test("closed panel stays passive, then verifies only the expected local deployment", async (t) => {
  const extension = resolve("dist/extension");
  const browser = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  t.after(() => browser.close());
  const worker = browser.serviceWorkers()[0] ?? await browser.waitForEvent("serviceworker");
  const requests: string[] = [];
  const health = {
    version: 1,
    mode: "local",
    deploymentId: "7c4c619e-d87a-444e-a916-eac2623d38c0",
    capabilities: ["health"],
  };
  let response: unknown = health;
  await browser.route("**/*", async (route) => {
    const request = route.request();
    if (request.url() === "https://hh.ru/vacancy/1") return route.fulfill({ body: "Vacancy" });
    if (!request.url().startsWith("http")) return route.continue();
    requests.push(request.url());
    assert.equal(request.method(), "GET");
    assert.equal(request.headers().authorization, undefined);
    assert.equal(request.headers().cookie, undefined);
    if (!response) return route.abort();
    await route.fulfill({ json: response });
  });
  const page = await browser.newPage();
  await page.goto("https://hh.ru/vacancy/1");
  assert.deepEqual(requests, []);
  await page.goto(new URL("/panel.html", worker.url()).href);
  await page.getByText("Локальная эмуляция AWS").waitFor();
  await page.getByText("https://127.0.0.1:3443").waitFor();
  await page.getByText(/Docker.*SAM/).waitFor();
  await page.getByText(/Запросы к ИИ оплачиваются отдельно/).waitFor();
  assert.deepEqual(requests, []);
  await page.getByLabel("Идентификатор развёртывания").fill(health.deploymentId);
  const connect = page.getByRole("button", { name: "Проверить подключение" });
  await connect.click();
  await page.getByText("Подключено").waitFor();
  assert.deepEqual(requests, ["https://127.0.0.1:3443/health"]);

  for (const invalid of [
    { ...health, deploymentId: "7c4c619e-d87a-444e-a916-eac2623d38c1" },
    { ...health, mode: "aws" },
    { ...health, version: 2 },
    { ...health, capabilities: [] },
  ]) {
    response = invalid;
    await connect.click();
    await page.getByText(/несовместимый|не совпадает/i).waitFor();
    assert.equal(await page.getByText("Подключено").count(), 0);
  }
  response = null;
  await connect.click();
  await page.getByText(/Сервер недоступен/).waitFor();
  response = health;
  await connect.click();
  await page.getByText("Подключено").waitFor();
  assert.deepEqual(new Set(requests), new Set(["https://127.0.0.1:3443/health"]));
});
