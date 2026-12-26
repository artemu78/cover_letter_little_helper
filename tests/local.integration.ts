import assert from "node:assert/strict";
import { X509Certificate, createHash } from "node:crypto";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { get, request } from "node:https";
import { execFileSync } from "node:child_process";
import { launchExtension } from "./browser.ts";
import { endpoint as loopback, healthPath, isHealth, isOwner, isAwsEndpoint, isDeploymentId, isCredential, isPreferences } from "../packages/contracts/health.ts";

const cloud = process.env.npm_lifecycle_event === "test:aws";
const endpoint = cloud ? process.env.TEST_AWS_ENDPOINT! : loopback;
const expected = process.env.EXPECTED_ID;
assert.ok(isDeploymentId(expected), "Set EXPECTED_ID to the ID from the owner command");
const offline = !cloud && process.env.OFFLINE === "1";
const ca = cloud ? undefined : readFileSync(process.env.TEST_CA ?? ".local/cert.pem");

if (cloud) {
  assert.ok(isAwsEndpoint(endpoint) && isOwner(process.env.HELPER_ACCOUNT));
  assert.equal(process.env.AUTHORIZE_PAID_AWS_TESTS, endpoint, "Authorize paid checks for this exact endpoint");
  assert.equal(process.env.TEST_DEVICES, "1", "Use a separate test stack");
  // Fail before registering any test that could pair or modify data.
  await verifyEndpoint();
}

function owner(...args: string[]) {
  const command = cloud ? "aws:device" : "device";
  const output = execFileSync("npm", ["--silent", "run", command, "--", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin" },
  });
  const result = JSON.parse(output);
  assert.equal(result.endpoint, endpoint);
  if (cloud) assert.equal(result.owner, process.env.HELPER_ACCOUNT);
  assert.equal(result.deploymentId, expected);
  return result;
}

function api(method: string, path: string, body?: unknown, token?: string, deploymentId = expected) {
  return new Promise<{ status: number, data: unknown }>((resolve, reject) => {
    const req = request(endpoint + "/v1/" + path, {
      ca, method, headers: {
        "Content-Type": "application/json",
        "X-Deployment-Id": deploymentId,
        ...(token && { Authorization: "Bearer " + token }),
      },
    }, response => {
      let raw = "";
      response.setEncoding("utf8");
      response.on("data", chunk => raw += chunk);
      response.on("error", reject);
      response.on("end", () => {
        try {
          const data = response.headers["content-type"] === "application/x-ndjson"
            ? raw.trim().split("\n").map(line => JSON.parse(line)) : JSON.parse(raw);
          resolve({ status: response.statusCode!, data });
        }
        catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
    req.end(body && JSON.stringify(body));
  });
}

function certificateArgs() {
  const key = new X509Certificate(ca!).publicKey.export({ type: "spki", format: "der" });
  const pin = createHash("sha256").update(key).digest("base64");
  return ["--ignore-certificate-errors-spki-list=" + pin];
}

const devices = { skip: process.env.TEST_DEVICES !== "1" || offline, timeout: 90000 };

async function verifyEndpoint() {
  if (offline) return assert.rejects(health(ca), { code: "ECONNREFUSED" });
  await assert.rejects(health(Buffer.alloc(0)), /self.signed|unable to verify/i);
  const result = await health(ca);
  assert.ok(isHealth(result));
  assert.equal(result.mode, cloud ? "aws" : "local");
  if (cloud) assert.equal(result.owner, process.env.HELPER_ACCOUNT);
  assert.equal(result.deploymentId, expected);
}

if (!cloud) test("the public health endpoint requires trusted TLS and returns the expected deployment", verifyEndpoint);

test("one device can redeem a code only once", devices, async t => {
  const details = owner("pair", "Chrome");
  t.after(() => owner("revoke", details.deviceId));
  const redeem = () => api("POST", "pair", { code: details.code });
  const results = await Promise.all([redeem(), redeem()]);
  assert.deepEqual(results.map(r => r.status).sort((a, b) => a - b), [200, 401]);
  assert.equal((await redeem()).status, 401);
});

test("devices share preferences and only the active generation can write", devices, async t => {
  const first = owner("pair", "Laptop");
  t.after(() => owner("revoke", first.deviceId));
  const second = owner("pair", "Desktop");
  t.after(() => owner("revoke", second.deviceId));
  const foreign = "7c4c619e-d87a-444e-a916-eac2623d38c0";
  const pair = async (code: string) => {
    const result = await api("POST", "pair", { code });
    assert.equal(result.status, 200);
    assert.ok(result.data && typeof result.data === "object" && "token" in result.data && isCredential(result.data.token));
    return result.data.token;
  };
  assert.equal((await api("POST", "pair", { code: first.code }, undefined, foreign)).status, 401);
  const laptop = await pair(first.code);
  const desktop = await pair(second.code);
  const read = (token?: string) => api("GET", "applicant", undefined, token);
  const save = (token: string, version: number, instructions: string) =>
    api("PATCH", "applicant", { version, instructions }, token);
  assert.equal((await read()).status, 401);
  assert.equal((await api("GET", "applicant", undefined, laptop, foreign)).status, 401);
  const before = await read(laptop);
  assert.equal(before.status, 200);
  assert.ok(isPreferences(before.data));
  const version = before.data.version;
  assert.equal((await save(laptop, version, "Кратко")).status, 200);
  const preferences = { version: version + 1, instructions: "Кратко" };
  assert.deepEqual((await read(desktop)).data, preferences);
  assert.equal((await save(desktop, version, "Устаревшая версия")).status, 409);
  const rotated = owner("rotate", first.deviceId);
  assert.equal((await read(laptop)).status, 401);
  const replacement = await pair(rotated.code);
  assert.equal((await save(laptop, preferences.version, "Старый токен")).status, 401);
  assert.deepEqual((await read(replacement)).data, preferences);
  owner("revoke", first.deviceId);
  assert.equal((await save(replacement, preferences.version, "Поздняя запись")).status, 401);
  assert.deepEqual((await read(desktop)).data, preferences);
  const pending = owner("rotate", first.deviceId);
  owner("revoke", first.deviceId);
  assert.equal((await api("POST", "pair", { code: pending.code })).status, 401);
});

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

test("Chrome pairs against the local API and reconnects after rotation", {
  ...devices, skip: cloud || devices.skip || process.env.UNTRUSTED === "1",
}, async t => {
  const { browser, panelUrl } = await launchExtension(t, "", process.env.TEST_PIN === "1" ? certificateArgs() : []);
  const page = await browser.newPage();
  await page.goto(panelUrl);
  await page.getByLabel("Идентификатор развёртывания").fill(expected);
  await page.getByRole("button", { name: "Проверить подключение" }).click();
  const pair = async (code: string) => {
    await page.getByLabel("Код сопряжения").fill(code);
    await page.getByRole("button", { name: "Подключить устройство" }).click();
    await page.getByLabel("Личные инструкции").waitFor();
  };
  const device = owner("pair", "Chrome");
  t.after(() => owner("revoke", device.deviceId));
  await pair(device.code);
  const instructions = page.getByLabel("Личные инструкции");
  await instructions.fill("С примерами");
  await page.getByRole("button", { name: "Сохранить" }).click();
  await page.getByText("Сохранено").waitFor();
  const replacement = owner("rotate", device.deviceId);
  await page.reload();
  await page.getByText(/Подключите устройство заново/).waitFor();
  await pair(replacement.code);
  assert.equal(await instructions.inputValue(), "С примерами");
});

test("Chrome checks the saved deployment over TLS without fallback", { skip: cloud }, async (t) => {
  const { browser, panelUrl } = await launchExtension(t, "", process.env.TEST_PIN === "1" ? certificateArgs() : []);
  const page = await browser.newPage();
  const urls: string[] = [];
  browser.on("request", request => {
    if (request.url().startsWith("http")) urls.push(request.url());
  });
  await page.goto(panelUrl);
  await page.getByLabel("Идентификатор развёртывания").fill(expected);
  await page.getByRole("button", { name: "Проверить подключение" }).click();
  const unavailable = offline || process.env.UNTRUSTED === "1";
  await page.getByText(unavailable ? /Сервер недоступен/ : /Подключено/).waitFor();
  assert.deepEqual(urls, [endpoint + healthPath]);
});
test("live vacancy history is shared by authenticated devices", devices, async t => {
  const device = owner("pair", "History");
  t.after(() => owner("revoke", device.deviceId));
  const { token } = (await api("POST", "pair", { code: device.code })).data as { token: string };
  const vacancy = { site: "hh.ru", vacancyId: "777", title: "Разработчик", employer: "Студия", description: "TypeScript" };
  const created = await api("POST", "chats", vacancy, token);
  assert.equal(created.status, 201);
  const chat = created.data as import("../packages/contracts/chat.ts").ChatSummary;
  const path = "chats/" + chat.id;
  assert.equal((await api("GET", path)).status, 401);
  const restored = await api("GET", path, undefined, token);
  assert.equal(restored.status, 200);
  assert.deepEqual((restored.data as import("../packages/contracts/chat.ts").Chat).vacancy, vacancy);
  const other = owner("pair", "Second device");
  t.after(() => owner("revoke", other.deviceId));
  const paired = (await api("POST", "pair", { code: other.code })).data as { token: string };
  const history = await api("GET", "chats", undefined, paired.token);
  assert.equal(history.status, 200);
  assert.deepEqual((history.data as unknown[]).find(item => (item as { id: string }).id === chat.id), chat);
});

test("concurrent chats keep their answers and operation histories separate", devices, async t => {
  const device = owner("pair", "Concurrent chats");
  t.after(() => owner("revoke", device.deviceId));
  const { token } = (await api("POST", "pair", { code: device.code })).data as { token: string };
  const chats = ["Первый ответ", "Второй ответ"].map(text => ({
    path: "chats/legacy-" + crypto.randomUUID(),
    turn: { operationId: crypto.randomUUID(), expectedRevision: 0, action: "answer", text },
  }));
  const replies = await Promise.all(chats.map(({ path, turn }) => api("POST", path + "/turns", turn, token)));
  for (const [index, { path, turn }] of chats.entries()) {
    assert.equal(replies[index].status, 200);
    const result = await api("GET", path + "/operations/" + turn.operationId, undefined, token);
    assert.equal(result.status, 200);
    const saved = result.data as import("../packages/contracts/chat.ts").Status;
    assert.equal(saved.calls, 1);
    assert.equal(saved.messages[0].text, turn.text);
    assert.equal(saved.events.at(-1)?.type, "done");
    assert.equal((await api("GET", path + "/operations/" + chats[1 - index].turn.operationId, undefined, token)).status, 404);
  }
});

test("a disconnected turn commits once and rejects changed input and stale revisions", devices, async t => {
  const device = owner("pair", "Conversation");
  t.after(() => owner("revoke", device.deviceId));
  const { token } = (await api("POST", "pair", { code: device.code })).data as { token: string };
  const chatId = "legacy-" + crypto.randomUUID();
  const operationId = crypto.randomUUID();
  const turn = { operationId, expectedRevision: 0, action: "answer", text: "Вёл команду" };
  const path = "chats/" + chatId;
  const post = (body: unknown) => api("POST", path + "/turns", body, token);
  const status = () => api("GET", path + "/operations/" + operationId, undefined, token);
  const started = Date.now();
  const first = await new Promise<string>((resolve, reject) => {
    const req = request(endpoint + "/v1/" + path + "/turns", {
      ca, method: "POST", headers: { "X-Deployment-Id": expected, Authorization: "Bearer " + token },
    }, response => {
      if (response.statusCode !== 200) return reject(new Error("Turn failed"));
      let partial = "";
      response.setEncoding("utf8");
      response.on("data", chunk => {
        partial += chunk;
        if (!partial.includes("\n")) return;
        resolve(partial.split("\n")[0]);
        response.destroy();
      });
    });
    req.on("error", reject);
    req.end(JSON.stringify(turn));
  });
  assert.equal(JSON.parse(first).type, "progress");
  // The simulator emits two deltas 1.2 s apart. An immediate status read
  // distinguishes live progress from a fully buffered reply.
  const firstByteMs = Date.now() - started;
  const initial = (await status()).data as import("../packages/contracts/chat.ts").Status;
  assert.equal(initial.active, operationId, "Progress arrived after completion (" + firstByteMs + " ms)");
  // Recover through status before replaying. An in-flight duplicate may return a partial event list.
  for (let attempt = 0; attempt < 30; attempt++) {
    const current = (await status()).data as import("../packages/contracts/chat.ts").Status;
    if (current.events?.at(-1)?.type === "done") break;
    await new Promise(resolve => setTimeout(resolve, 350));
  }
  const duplicate = post(turn);
  assert.equal((await post({ ...turn, text: "Другое" })).status, 409);
  assert.equal((await post({ ...turn, operationId: crypto.randomUUID() })).status, 409);
  const replay = await post(turn);
  assert.equal(replay.status, 200);
  const saved = (await status()).data as import("../packages/contracts/chat.ts").Status;
  assert.equal(saved.calls, 1);
  assert.equal(saved.messages.length, 2);
  assert.equal(saved.events.at(-1)?.type, "done");
  assert.deepEqual(replay.data, saved.events);
  assert.deepEqual((await duplicate).data, saved.events);
  assert.deepEqual(saved.events.map(event => event.type), ["progress", "delta", "delta", "usage", "done"]);
  assert.deepEqual(saved.events.map(event => event.sequence),
    [0, 1, 2, 3, 4]);
  const next = { ...turn, expectedRevision: 2, operationId: crypto.randomUUID(), text: "Ещё один ответ" };
  assert.equal((await post(next)).status, 200);
  const resumed = (await api("GET", path + "/operations/" + next.operationId, undefined, token)).data as
    import("../packages/contracts/chat.ts").Status;
  assert.equal(resumed.calls, 2);
  assert.equal(resumed.messages.length, 4);
});
test("Chrome resumes a streamed turn with one simulated call", { ...devices, skip: cloud || devices.skip }, async t => {
  const { mkdtempSync, rmSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const profile = mkdtempSync(tmpdir() + "/conversation-");
  t.after(() => rmSync(profile, { recursive: true, force: true }));
  const launch = () => launchExtension(t, profile, certificateArgs());
  const device = owner("pair", "Chrome");
  t.after(() => owner("revoke", device.deviceId));
  const first = await launch();
  const page = await first.browser.newPage();
  await page.goto(first.panelUrl);
  await page.getByLabel("Идентификатор развёртывания").fill(expected);
  await page.getByRole("button", { name: "Проверить подключение" }).click();
  await page.getByLabel("Код сопряжения").fill(device.code);
  await page.getByRole("button", { name: "Подключить устройство" }).click();
  const requirement = "Тестовый навык " + crypto.randomUUID();
  await page.getByLabel("Описание вакансии").fill(requirement);
  await page.getByRole("button", { name: "Создать чат" }).click();
  await page.getByLabel("Сообщение").fill("Пишу на TypeScript");
  // Hold the status read so even a fast simulator leaves a pending operation for the next panel.
  await page.route("**/operations/**", route => route.abort());
  const sent = page.waitForResponse(response => response.url().endsWith("/turns") && response.ok());
  await page.getByRole("button", { name: "Отправить" }).click();
  await (await sent).finished();
  await first.browser.close();
  const second = await launch();
  const restored = await second.browser.newPage();
  await restored.goto(second.panelUrl);
  await restored.getByText("Вызовов симулятора: 1").waitFor();
  const answer = restored.getByText("Какой у вас опыт по требованию «" + requirement + "»?", { exact: true });
  await restored.getByText("Ответ сохранён").waitFor();
  await answer.waitFor();
  assert.equal(await answer.count(), 1);
});
test("an interrupted turn requires an explicit retry and preserves the applicant input", devices, async t => {
  const device = owner("pair", "Interrupted");
  t.after(() => owner("revoke", device.deviceId));
  const pair = async (code: string) => (await api("POST", "pair", { code })).data as { token: string };
  const { token } = await pair(device.code);
  const chatId = "legacy-" + crypto.randomUUID();
  const operationId = crypto.randomUUID();
  const path = "chats/" + chatId;
  const turn = { operationId, expectedRevision: 0, action: "answer", text: "Стаж 5 лет" };
  const started = Date.now();
  await new Promise<void>((resolve, reject) => {
    const req = request(endpoint + "/v1/" + path + "/turns", {
      ca, method: "POST", headers: { "X-Deployment-Id": expected, Authorization: "Bearer " + token },
    }, response => {
      if (response.statusCode !== 200) return reject(new Error("Turn failed"));
      response.once("data", () => {
        response.destroy();
        resolve();
      });
    });
    req.on("error", reject);
    req.end(JSON.stringify(turn));
  });
  const replacement = await pair(owner("rotate", device.deviceId).code);
  const read = async (id: string) => {
    const result = await api("GET", path + "/operations/" + id, undefined, replacement.token);
    assert.equal(result.status, 200);
    return result.data as import("../packages/contracts/chat.ts").Status;
  };
  await new Promise(resolve => setTimeout(resolve, 18000 - (Date.now() - started)));
  const interrupted = await read(operationId);
  assert.equal(interrupted.events.at(-1)?.uncertain, true);
  assert.equal(interrupted.calls, 1);
  assert.deepEqual(interrupted.messages, [{ role: "applicant", text: turn.text }]);
  const retry = { ...turn, action: "retry", retryOf: operationId, operationId: crypto.randomUUID(),
    expectedRevision: interrupted.revision };
  assert.equal((await api("POST", path + "/turns", retry, replacement.token)).status, 200);
  const saved = await read(retry.operationId);
  assert.equal(saved.calls, 2);
  assert.equal(saved.messages.length, 2);
  assert.equal(saved.events.at(-1)?.type, "done");
});
