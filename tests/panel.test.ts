import assert from "node:assert/strict";
import { test } from "node:test";
import { launchExtension } from "./browser.ts";
import { endpoint } from "../packages/contracts/health.ts";

test("Chrome restores a paired device and asks to pair again after a 401", async t => {
  const { browser, panelUrl } = await launchExtension(t);
  const deploymentId = "7c4c619e-d87a-444e-a916-eac2623d38c0";
  const health = { version: 1, mode: "local", deploymentId, capabilities: ["health"] };
  const token = "b".repeat(96);
  const paths: string[] = [];
  let revoked = false;
  let redirect = false;
  let wrongTarget = false;
  await browser.route("https://127.0.0.1:3443/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    paths.push(path);
    const headers = request.headers();
    assert.equal(headers.cookie, undefined);
    if (path === "/health") {
      assert.equal(headers.authorization, undefined);
      return route.fulfill({ json: wrongTarget ? { ...health, deploymentId: "7c4c619e-d87a-444e-a916-eac2623d38c1" } : health });
    }
    assert.equal(headers["x-deployment-id"], deploymentId);
    if (path === "/v1/pair") {
      assert.equal(headers.authorization, undefined);
      assert.deepEqual(request.postDataJSON(), { code: "a".repeat(96) });
      if (redirect) return route.fulfill({ status: 307, headers: { location: endpoint + "/redirect" } });
      return route.fulfill({ json: { token } });
    }
    assert.equal(path, "/v1/applicant");
    assert.equal(headers.authorization, "Bearer " + token);
    if (revoked) return route.fulfill({ status: 401, json: { error: "unauthorized" } });
    const data = request.method() === "PATCH" ? request.postDataJSON() : { version: 1, instructions: "Кратко" };
    return route.fulfill({ json: { ...data, version: data.version + 1 } });
  });
  const page = await browser.newPage();
  await page.goto(panelUrl);
  await page.getByLabel("Идентификатор развёртывания").fill(deploymentId);
  await page.getByRole("button", { name: "Проверить подключение" }).click();
  const pair = async () => {
    await page.getByLabel("Код сопряжения").fill("a".repeat(96));
    await page.getByRole("button", { name: "Подключить устройство" }).click();
  };
  redirect = true;
  await pair();
  await page.getByText(/Сервер недоступен/).waitFor();
  assert.deepEqual(paths, ["/health", "/health", "/v1/pair"]);
  redirect = false;
  await pair();
  const instructions = page.getByLabel("Личные инструкции");
  await instructions.waitFor();
  assert.equal(await instructions.inputValue(), "Кратко");
  await instructions.fill("С примерами");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await page.getByText("Сохранено").waitFor();
  await page.reload();
  await instructions.waitFor();
  wrongTarget = true;
  await page.reload();
  await page.getByText(/не совпадает/).waitFor();
  assert.equal(paths.at(-1), "/health");
  wrongTarget = false;
  revoked = true;
  await page.reload();
  await page.getByText(/Подключите устройство заново/).waitFor();
  revoked = false;
  await pair();
  await instructions.waitFor();
});

test("closed panel stays passive, then verifies only the expected local deployment", async (t) => {
  const { browser, panelUrl } = await launchExtension(t);
  const requests: string[] = [];
  browser.on("request", request => {
    if (request.url().startsWith("http") && request.url() !== "https://hh.ru/vacancy/1") {
      requests.push(request.url());
    }
  });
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
    assert.equal(request.method(), "GET");
    assert.equal(request.headers().authorization, undefined);
    assert.equal(request.headers().cookie, undefined);
    if (!response) return route.abort();
    await route.fulfill({ json: response });
  });
  const page = await browser.newPage();
  await page.goto("https://hh.ru/vacancy/1");
  assert.deepEqual(requests, []);
  await page.goto(panelUrl);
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
