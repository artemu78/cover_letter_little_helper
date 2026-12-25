import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { get, request } from "node:https";
import { execFileSync } from "node:child_process";
import { launchExtension } from "./browser.ts";
import { endpoint, healthPath, isLocalHealth, isDeploymentId, isCredential, isPreferences } from "../packages/contracts/health.ts";

const expected = process.env.EXPECTED_ID;
assert.ok(isDeploymentId(expected), "Set EXPECTED_ID to the ID from the first local startup");
const offline = process.env.OFFLINE === "1";
const ca = readFileSync(process.env.TEST_CA ?? ".local/cert.pem");

function owner(...args: string[]) {
  const output = execFileSync("npm", ["--silent", "run", "device", "--", ...args], {
    encoding: "utf8",
    env: { ...process.env, PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin" },
  });
  const result = JSON.parse(output);
  assert.equal(result.endpoint, endpoint);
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
        try { resolve({ status: response.statusCode!, data: JSON.parse(raw) }); }
        catch (error) { reject(error); }
      });
    });
    req.on("error", reject);
    req.end(body && JSON.stringify(body));
  });
}

const devices = { skip: process.env.TEST_DEVICES !== "1" || offline, timeout: 90000 };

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
  ...devices, skip: devices.skip || process.env.UNTRUSTED === "1",
}, async t => {
  const { browser, panelUrl } = await launchExtension(t);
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

test("the public health endpoint requires trusted TLS and returns the local deployment", async () => {
  if (offline) return assert.rejects(health(ca), { code: "ECONNREFUSED" });
  await assert.rejects(health(Buffer.alloc(0)), /self.signed|unable to verify/i);
  const result = await health(ca);
  assert.ok(isLocalHealth(result));
  assert.equal(result.deploymentId, expected);
});

test("Chrome checks the saved deployment over TLS without fallback", async (t) => {
  const { browser, panelUrl } = await launchExtension(t);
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
