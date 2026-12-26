import assert from "node:assert/strict";
import { test } from "node:test";
import { launchExtension } from "./browser.ts";
import { endpoint } from "../packages/contracts/health.ts";

const id = "7c4c619e-d87a-444e-a916-eac2623d38c0";
const cloud = "https://abc123.lambda-url.us-east-1.on.aws";
const owner = "123456789012";
const health = { version: 1, deploymentId: id, capabilities: ["health", "interview"] };

const other = "https://xyz789.lambda-url.us-east-1.on.aws";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function setup(t: import("node:test").TestContext) {
  const { browser, panelUrl } = await launchExtension(t, "", [], [cloud, other]);
  let offline = false;
  let deleted = false;
  const created = new Set<string>();
  const turn = deferred();
  const release = deferred();
  const paths: string[] = [];
  const requests: string[] = [];
  await browser.route(/^https:/, async route => {
    const url = new URL(route.request().url());
    requests.push(url.origin);
    paths.push(url.href);
    if (url.pathname.endsWith("/turns")) {
      turn.resolve();
      await release.promise;
      return route.fulfill({ contentType: "application/x-ndjson", body: "" });
    }
    if (url.origin !== endpoint) {
      if (offline) return route.abort();
      if (url.pathname === "/health") {
        assert.equal(route.request().headers().authorization, undefined);
        return route.fulfill({ json: { ...health, mode: "aws", ...(deleted && { deleted: true }), owner: url.origin === other ? "000000000000" : owner } });
      }
      if (url.pathname === "/v1/pair") return route.fulfill({ json: { token: "c".repeat(96) } });
      assert.equal(route.request().headers().authorization, "Bearer " + "c".repeat(96));
      if (url.pathname === "/v1/applicant") return route.fulfill({ json: { version: 1, instructions: "Облако" } });
    }
    if (url.pathname === "/health") return route.fulfill({ json: { ...health, mode: "local" } });
    if (url.pathname === "/v1/pair") return route.fulfill({ json: { token: "b".repeat(96) } });
    if (url.pathname === "/v1/chats") {
      const chat = { id: "one", title: "Тест", employer: "Компания", expires: Date.now() + 86400000 };
      if (route.request().method() === "GET") return route.fulfill({ json: created.has(url.origin) ? [chat] : [] });
      created.add(url.origin);
      return route.fulfill({ json: chat });
    }
    if (url.pathname.includes("/operations/")) return route.fulfill({ status: 404, json: { error: "unknown" } });
    if (url.pathname === "/v1/chats/one") return route.fulfill({ json: { revision: 0, messages: [] } });
    if (url.pathname === "/v1/profile") return route.fulfill({ json: { version: 0, facts: [], stories: [] } });
    return route.fulfill({ json: { version: 1, instructions: "Локально" } });
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await page.goto(panelUrl);
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const deployment = page.getByLabel("Идентификатор развёртывания");
  await deployment.fill(id);
  await button("Проверить подключение").click();
  await page.getByLabel("Код сопряжения").fill("a".repeat(96));
  await button("Подключить устройство").click();
  const instructions = page.getByLabel("Личные инструкции");
  await instructions.fill("Черновик");
  async function preview(origin = cloud) {
    await button(origin === cloud ? "Реальный AWS" : "Изменить подключение AWS").click();
    await page.getByLabel("Аккаунт владельца AWS").fill(owner);
    await page.getByLabel("Адрес сервера AWS").fill(origin);
    await page.getByLabel("Идентификатор AWS").fill(id);
    await button("Продолжить").click();
    await page.getByText("Реальный AWS может повлечь расходы.").waitFor();
    assert.match(await page.locator("main").innerText(), new RegExp(owner));
    assert.ok((await page.locator("main").innerText()).includes(origin));
  }
  return { page, button, preview, instructions, requests, paths, turn, release, retire: () => { deleted = true; }, stop: () => { offline = true; } };
}

test("canceling AWS activation preserves the local connection without contacting AWS", async t => {
  const { button, preview, instructions, requests } = await setup(t);
  await preview();
  await button("Отмена").click();
  assert.equal(await instructions.inputValue(), "Черновик");
  assert.deepEqual([...new Set(requests)], [endpoint]);
});

test("AWS isolates credentials even for equal IDs and rejects changed owners and outages", async t => {
  const { page, button, preview, requests, instructions, stop } = await setup(t);
  const accept = () => button("Понимаю, подключиться к AWS").click();
  await preview();
  await accept();
  await page.getByLabel("Код сопряжения").fill("a".repeat(96));
  await button("Подключить устройство").click();
  await instructions.waitFor();
  assert.equal(await instructions.inputValue(), "Облако");
  await preview(other);
  assert.ok(!requests.includes(other));
  await accept();
  await page.getByText(/Несовместимый сервер/).waitFor();
  assert.equal(requests.filter(origin => origin === other).length, 1);
  await button("Отмена").click();
  await page.reload();
  await instructions.waitFor();
  assert.equal(await instructions.inputValue(), "Облако");
  stop();
  const before = requests.length;
  await page.reload();
  await page.getByText(/Сервер недоступен/).waitFor();
  assert.deepEqual(requests.slice(before), [cloud]);
  await button("Локальная эмуляция AWS").click();
  await page.getByLabel("Идентификатор развёртывания").fill(id);
  await button("Проверить подключение").click();
  await instructions.waitFor();
  assert.equal(await instructions.inputValue(), "Локально");
});

test("a switch during a local turn keeps the operation and its draft on the original endpoint", async t => {
  const { page, button, preview, paths, turn, release } = await setup(t);
  t.after(() => release.resolve());
  await page.getByLabel("Описание вакансии").fill("Тест");
  await button("Создать чат").click();
  await page.getByLabel("Сообщение").fill("Локальный ответ");
  await button("Отправить").click();
  await turn.promise;
  await preview();
  await button("Понимаю, подключиться к AWS").click();
  await page.getByLabel("Код сопряжения").fill("a".repeat(96));
  await button("Подключить устройство").click();
  await page.getByLabel("Личные инструкции").waitFor();
  release.resolve();
  await page.getByLabel("Описание вакансии").fill("Тест");
  await button("Создать чат").click();
  assert.equal(await page.getByLabel("Сообщение").inputValue(), "");
  assert.deepEqual(paths.filter(path => path.endsWith("/turns")), [endpoint + "/v1/chats/one/turns"]);
  assert.ok(!paths.some(path => path.startsWith(cloud) && path.includes("/operations/")));
  await button("Локальная эмуляция AWS").click();
  await page.getByLabel("Идентификатор развёртывания").fill(id);
  await button("Проверить подключение").click();
  await page.getByLabel("Сообщение").waitFor();
  assert.equal(await page.getByLabel("Сообщение").inputValue(), "Локальный ответ");
});

test("an AWS recheck verifies the active target and a retired target clears only its own records", async t => {
  const { page, button, preview, instructions, retire } = await setup(t);
  const accept = () => button("Понимаю, подключиться к AWS").click();
  await preview();
  await accept();
  await page.getByLabel("Код сопряжения").fill("a".repeat(96));
  await button("Подключить устройство").click();
  await instructions.waitFor();
  const verified = page.waitForResponse(response => response.url() === cloud + "/health", { timeout: 4000 });
  await button("Проверить подключение").click();
  await verified;
  await page.getByText("Подключено").waitFor();
  await button("Локальная эмуляция AWS").click();
  await page.getByLabel("Идентификатор развёртывания").fill(id);
  await button("Проверить подключение").click();
  await instructions.waitFor();
  retire();
  await preview();
  await accept();
  await page.getByText("Данные удалены.").waitFor();
  await instructions.waitFor();
  assert.equal(await instructions.inputValue(), "Локально");
  const stored = await page.evaluate(() => chrome.storage.local.get(null));
  assert.ok(!(cloud + "/" + id in stored));
  assert.ok(endpoint + "/" + id in stored);
});

test("local history pruning preserves pasted cloud chats with the same deployment ID", async t => {
  const { page, instructions } = await setup(t);
  const cloudKey = "pasted/1/" + cloud + "/" + id;
  const localKey = "pasted/1/" + id;
  await page.evaluate(keys => chrome.storage.session.set({
    [keys.cloudKey]: { id: "expired" }, [keys.localKey]: { id: "expired" },
  }), { cloudKey, localKey });
  await page.route(endpoint + "/v1/chats/expired", route => route.fulfill({ status: 410, json: { error: "expired" } }));
  await page.reload();
  await instructions.waitFor();
  await page.waitForFunction(async key => !(key in await chrome.storage.session.get(key)), localKey);
  const stored = await page.evaluate(() => chrome.storage.session.get(null));
  assert.deepEqual(stored[cloudKey], { id: "expired" });
});

test("an offline device can explicitly forget a retired AWS target without touching local data", async t => {
  const { page, button, preview, instructions, requests, stop } = await setup(t);
  await preview();
  await button("Понимаю, подключиться к AWS").click();
  await page.getByLabel("Код сопряжения").fill("a".repeat(96));
  await button("Подключить устройство").click();
  await instructions.waitFor();
  await button("Локальная эмуляция AWS").click();
  await page.getByLabel("Идентификатор развёртывания").fill(id);
  await button("Проверить подключение").click();
  await instructions.waitFor();
  stop();
  const before = requests.filter(origin => origin === cloud).length;
  await preview();
  await button("Удалить только с этого устройства").click();
  await button("Отмена").click();
  const stored = () => page.evaluate(() => chrome.storage.local.get(null));
  assert.ok(cloud + "/" + id in await stored());
  await preview();
  await button("Удалить только с этого устройства").click();
  await button("Подтвердить очистку устройства").click();
  await page.getByText("Данные удалены с этого устройства.").waitFor();
  assert.equal(await instructions.inputValue(), "Локально");
  const data = await stored();
  assert.ok(!(cloud + "/" + id in data));
  assert.ok(endpoint + "/" + id in data);
  assert.equal(requests.filter(origin => origin === cloud).length, before);
});

test("a late model save on the local target cannot disable the AWS simulator", async t => {
  const { page, button, preview } = await setup(t);
  const started = deferred();
  const release = deferred();
  t.after(() => release.resolve());
  await page.route(endpoint + "/v1/providers/openai/consent", async route => {
    started.resolve();
    await release.promise;
    await route.fulfill({ json: { approved: true } });
  });
  await page.getByLabel("Провайдер").selectOption("openai");
  await page.getByLabel("API-ключ").fill("test-key");
  await page.getByLabel("Модель", { exact: true }).fill("local-model");
  await button("Сохранить модель").click();
  await started.promise;
  await preview();
  await button("Понимаю, подключиться к AWS").click();
  await page.getByLabel("Код сопряжения").fill("a".repeat(96));
  await button("Подключить устройство").click();
  await page.getByText("Симулятор", { exact: true }).waitFor();
  release.resolve();
  await page.waitForFunction(async key => key in await chrome.storage.local.get(key), endpoint + "/" + id + "/model");
  await page.getByLabel("Описание вакансии").fill("Тест");
  await button("Создать чат").click();
  await page.getByLabel("Сообщение").waitFor();
  assert.equal(await page.getByText("Одобрите профиль опыта, чтобы начать интервью.").count(), 0);
});
