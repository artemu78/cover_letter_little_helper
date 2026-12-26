import assert from "node:assert/strict";
import { test } from "node:test";
import { launchExtension } from "./browser.ts";
import { endpoint } from "../packages/contracts/health.ts";

test("Chrome restores a paired device and asks to pair again after a 401", async t => {
  const { browser, panelUrl } = await launchExtension(t);
  const deploymentId = "7c4c619e-d87a-444e-a916-eac2623d38c0";
  const health = { version: 1, mode: "local", deploymentId, capabilities: ["health", "interview"] };
  const token = "b".repeat(96);
  const paths: string[] = [];
  let revoked = false;
  const turns: import("../packages/contracts/chat.ts").Turn[] = [];
  let missingStatus = 6;
  let rejectTurn = false;
  let redirect = false;
  let wrongTarget = false;
  let conflict = false;
  let olderBackend = false;
  let restoredLanguages: import("../packages/contracts/chat.ts").LanguageChoices | undefined;
  let staleReceipt = false;
  await browser.route("https://127.0.0.1:3443/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    paths.push(path);
    const headers = request.headers();
    assert.equal(headers.cookie, undefined);
    if (path === "/health") {
      assert.equal(headers.authorization, undefined);
      if (olderBackend) return route.fulfill({ json: { ...health, capabilities: ["health"] } });
      return route.fulfill({ json: wrongTarget ? { ...health, deploymentId: "7c4c619e-d87a-444e-a916-eac2623d38c1" } : health });
    }
    assert.equal(headers["x-deployment-id"], deploymentId);
    if (path === "/v1/pair") {
      assert.equal(headers.authorization, undefined);
      assert.deepEqual(request.postDataJSON(), { code: "a".repeat(96) });
      if (redirect) return route.fulfill({ status: 307, headers: { location: endpoint + "/redirect" } });
      return route.fulfill({ json: { token } });
    }
    if (path === "/v1/chats") {
      const chat = { id: "one", title: "Тест", employer: "Компания", expires: Date.now() + 86400000 };
      return route.fulfill({ json: request.method() === "GET" ? [chat] : chat });
    }
    if (path === "/v1/chats/one" && !turns.length) return route.fulfill({ json: { revision: 0, messages: [] } });
    if (path.startsWith("/v1/chats/")) {
      const chatId = path.split("/")[3];
      if (request.method() === "POST" && rejectTurn) {
        return route.fulfill({ status: 409, json: { error: "conflict" } });
      }
      if (request.method() === "POST") turns.push(request.postDataJSON());
      if (path.includes("/operations/") && missingStatus > 0) {
        missingStatus--;
        return route.fulfill({ status: 404, json: { error: "unknown" } });
      }
      const turn = turns.at(-1)!;
      if (staleReceipt && path.includes("/operations/")) {
        return route.fulfill({ json: {
          turn: turns[0], latest: turn.operationId, languages: restoredLanguages, revision: 3,
          messages: [], events: [{ type: "error", sequence: 0 }],
        } });
      }
      const done = staleReceipt || turn.action === "retry";
      const events = [
        { chatId, operationId: turn.operationId, sequence: 0, type: "progress" },
        { chatId, operationId: turn.operationId, sequence: 1, type: done ? "done" : "error", uncertain: !done },
      ];
      if (request.method() === "POST") {
        return route.fulfill({ contentType: "application/x-ndjson", body: events.map(e => JSON.stringify(e)).join("\n") + "\n" });
      }
      return route.fulfill({ json: {
        events, turn, revision: done ? 3 : 1, calls: turns.length, languages: restoredLanguages,
        messages: [{ role: "applicant", text: turn.text }],
      } });
    }
    if (path === "/v1/profile") return route.fulfill({ json: { version: 0, facts: [], stories: [] } });
    assert.equal(path, "/v1/applicant");
    assert.equal(headers.authorization, "Bearer " + token);
    if (revoked) return route.fulfill({ status: 401, json: { error: "unauthorized" } });
    if (conflict && request.method() === "PATCH") return route.fulfill({ status: 409, json: { error: "conflict" } });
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
  await page.getByLabel("Описание вакансии").fill("Тест");
  await page.getByRole("button", { name: "Создать чат" }).click();
  await page.getByLabel("Сообщение").fill("Опыт разработки");
  const send = page.getByRole("button", { name: "Отправить" });
  await send.evaluate(element => {
    const button = element as HTMLButtonElement;
    button.click();
    button.click();
  });
  const checkStatus = page.getByRole("button", { name: "Проверить статус" });
  await checkStatus.waitFor();
  assert.equal(missingStatus, 3);
  await page.reload();
  await checkStatus.waitFor();
  assert.equal(missingStatus, 0);
  assert.equal(turns.length, 1);
  await checkStatus.click();
  const retry = page.getByRole("button", { name: "Повторить" });
  await retry.waitFor();
  const operation = "/v1/chats/one/operations/" + turns[0].operationId;
  assert.equal(paths.filter(path => path === operation).length, 7);
  assert.equal(turns.length, 1);
  await retry.click();
  await page.getByText("Ответ сохранён").waitFor();
  assert.equal(turns.length, 2);
  assert.notEqual(turns[1].operationId, turns[0].operationId);
  assert.equal(turns[1].retryOf, turns[0].operationId);
  assert.equal(turns[1].text, turns[0].text);
  const message = page.getByLabel("Сообщение");
  assert.equal(await message.inputValue(), "");
  await message.fill("Мой черновик");
  // Another panel submitted a turn that failed while this draft was open.
  turns.push({ action: "answer", text: "Другой ответ", operationId: "other", expectedRevision: 3 });
  await page.reload();
  await retry.click();
  await page.getByText("Ответ сохранён").waitFor();
  assert.equal(turns[3].retryOf, "other");
  assert.equal(await message.inputValue(), "Мой черновик");
  await page.reload();
  await page.getByText("Ответ сохранён").waitFor();
  assert.equal(await message.inputValue(), "Мой черновик");
  rejectTurn = true;
  await send.click();
  const letter = page.getByLabel("Язык письма");
  await letter.selectOption("fr");
  await checkStatus.click();
  await page.getByText("Ответ сохранён").waitFor();
  assert.equal(await letter.inputValue(), "fr");
  assert.equal(await message.inputValue(), "Мой черновик");
  rejectTurn = false;
  olderBackend = true;
  await send.click();
  await page.getByText(/Обновите локальный сервер/).waitFor();
  assert.equal(turns.length, 4);
  olderBackend = false;
  restoredLanguages = { interview: "de", letter: "es" };
  await page.reload();
  await page.getByText(/Выберите русский/).waitFor();
  const interview = page.getByLabel("Язык интервью");
  assert.equal(await interview.inputValue(), "de");
  assert.equal(await letter.inputValue(), "es");
  assert.equal(await send.isDisabled(), true);
  await interview.selectOption("ru");
  assert.equal(await send.isEnabled(), true);
  assert.equal(await letter.inputValue(), "es");
  staleReceipt = true;
  restoredLanguages = { interview: "en", letter: "de" };
  const latest = page.waitForResponse(response => response.url().endsWith("/v1/chats/one"));
  await send.click();
  await latest;
  await page.getByText("Ответ сохранён").waitFor();
  assert.equal(await interview.inputValue(), "en");
  assert.equal(await letter.inputValue(), "de");
  assert.equal(await retry.count(), 0);
  conflict = true;
  await instructions.fill("Черновик");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await page.getByText(/Настройки изменились/).waitFor();
  wrongTarget = true;
  await page.getByRole("button", { name: "Проверить подключение" }).click();
  await page.getByText(/не совпадает/).waitFor();
  assert.equal(await instructions.inputValue(), "Черновик");
  wrongTarget = false;
  conflict = false;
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

test("a draft cannot use a replacement token from another Chrome panel", async t => {
  const { browser, panelUrl } = await launchExtension(t);
  const deploymentId = "7c4c619e-d87a-444e-a916-eac2623d38c0";
  const health = { version: 1, mode: "local", deploymentId, capabilities: ["health"] };
  let token = "b".repeat(96);
  let writes = 0;
  await browser.route(endpoint + "/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/health") return route.fulfill({ json: health });
    if (path === "/v1/pair") return route.fulfill({ json: { token } });
    if (request.headers().authorization !== "Bearer " + token) {
      return route.fulfill({ status: 401, json: { error: "unauthorized" } });
    }
    if (path === "/v1/profile") return route.fulfill({ json: { version: 0, facts: [], stories: [] } });
    if (path === "/v1/chats") return route.fulfill({ json: [] });
    if (request.method() === "PATCH") writes++;
    return route.fulfill({ json: { version: 1, instructions: "Кратко" } });
  });
  const first = await browser.newPage();
  await first.goto(panelUrl);
  await first.getByLabel("Идентификатор развёртывания").fill(deploymentId);
  await first.getByRole("button", { name: "Проверить подключение" }).click();
  const pair = async (page: typeof first, code: string) => {
    await page.getByLabel("Код сопряжения").fill(code);
    await page.getByRole("button", { name: "Подключить устройство" }).click();
    await page.getByLabel("Личные инструкции").waitFor();
  };
  await pair(first, "a".repeat(96));
  await first.getByLabel("Личные инструкции").fill("Старый черновик");
  token = "c".repeat(96);
  const second = await browser.newPage();
  await second.goto(panelUrl);
  await second.getByText(/Подключите устройство заново/).waitFor();
  await pair(second, "d".repeat(96));
  await first.getByRole("button", { name: "Сохранить" }).click();
  await first.getByText(/Подключите устройство заново/).waitFor();
  assert.equal(writes, 0);
  await second.reload();
  await second.getByLabel("Личные инструкции").waitFor();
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
