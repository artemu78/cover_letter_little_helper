import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test, type TestContext } from "node:test";
import {
  DynamoDBClient, GetItemCommand, TransactGetItemsCommand, TransactWriteItemsCommand,
  type AttributeValue,
} from "@aws-sdk/client-dynamodb";
import { launchExtension } from "./browser.ts";
import { endpoint } from "../packages/contracts/health.ts";

process.env.DYNAMODB_ENDPOINT = "http://dynamodb:8000";
const { handler } = await import("../packages/backend/handler.ts");
const deploymentId = crypto.randomUUID();
const token = "b".repeat(96);
const headers = { "X-Deployment-Id": deploymentId, Authorization: "Bearer " + token };

const targets = {
  openrouter: "https://openrouter.ai/api/v1",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  deepseek: "https://api.deepseek.com",
  routerai: "https://routerai.ru/api/v1",
};

function streamFrames(url: string) {
  if (url.includes("anthropic")) return [
    { type: "message_start", message: { usage: { input_tokens: 8, cache_read_input_tokens: 2 } } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "При" } },
    { type: "content_block_delta", delta: { type: "text_delta", text: "вет" } },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ];
  if (url.includes("googleapis")) return [
    { candidates: [{ content: { parts: [{ text: "При" }] } }] },
    { candidates: [{ content: { parts: [{ text: "вет" }] }, finishReason: "STOP" }],
      usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 3, cachedContentTokenCount: 2 } },
  ];
  return [
    { choices: [{ delta: { content: "При" } }] },
    { choices: [{ delta: { content: "вет" }, finish_reason: "stop" }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 3,
      ...(url.includes("deepseek") ? { prompt_cache_hit_tokens: 2 } : { prompt_tokens_details: { cached_tokens: 2 } }) } },
    "[DONE]",
  ];
}

function stream(url: string) {
  const bytes = Buffer.from(streamFrames(url).map(frame => "data: " + (typeof frame === "string" ? frame : JSON.stringify(frame)) + "\r\n\r\n").join(""));
  return new Response(new ReadableStream({
    start(controller) {
      for (let i = 0; i < bytes.length; i += 7) controller.enqueue(bytes.subarray(i, i + 7));
      controller.close();
    },
  }), { headers: { "Content-Type": "text/event-stream" } });
}

// Keep the Lambda handler and graph real. Stand in for the two external services.
function services(t: TestContext, response = stream) {
  type Item = Record<string, AttributeValue>;
  const records = new Map<string, Item>([
    ["local", { id: { S: deploymentId } }],
    ["device#" + token.slice(0, 32), {
      deploymentId: { S: deploymentId }, generation: { S: "one" },
      tokenHash: { S: createHash("sha256").update(token).digest("hex") },
    }],
  ]);
  const read = (Key: Item) => ({ Item: records.get(Key.name.S!) });
  t.mock.method(DynamoDBClient.prototype, "send", async (command: unknown) => {
    if (command instanceof GetItemCommand) return read(command.input.Key!);
    if (command instanceof TransactGetItemsCommand) {
      return { Responses: command.input.TransactItems!.map(item => read(item.Get!.Key!)) };
    }
    assert.ok(command instanceof TransactWriteItemsCommand);
    for (const { Put } of command.input.TransactItems!) {
      if (Put) records.set(Put.Item!.name.S!, Put.Item!);
    }
    return {};
  });
  const calls: Request[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const request = new Request(url, init);
    calls.push(request);
    if (request.method === "GET") {
      if (request.url.includes("googleapis.com")) return Response.json({
        models: [{ name: "models/example", inputTokenLimit: 8192, outputTokenLimit: 1024,
          supportedGenerationMethods: ["generateContent"] }],
      });
      return new Response(null, { status: 503 });
    }
    if (JSON.stringify([...request.headers]).includes("rejected-key")) {
      return Response.json({ error: "rejected-key" }, { status: 401 });
    }
    return response(url);
  });
  return calls;
}

test("the API refuses an unapproved provider before accepting a turn or calling the provider", async t => {
  const calls = services(t);
  const event = {
    httpMethod: "POST", path: "/v1/chats/one/turns",
    headers: { ...headers, "X-Provider-Key": "example-key" },
    body: JSON.stringify({
      action: "answer", operationId: "first", expectedRevision: 0, text: "Опыт",
      selection: { provider: "openai", model: "example" },
    }),
  };
  assert.equal((await handler(event)).statusCode, 403);
  assert.equal(calls.length, 0);
  assert.equal((await handler({ ...event, httpMethod: "GET", path: "/v1/chats/one/operations/first" })).statusCode, 404);
});

test("incomplete streams never commit a reply and missing usage is marked", async t => {
  const calls = services(t, () => new Response(
    'data: {"choices":[{"delta":{"content":"Часть"}}],"usage":{"prompt_tokens":12}}\n\n',
    { headers: { "Content-Type": "text/event-stream" } },
  ));
  const event = { httpMethod: "POST", path: "/v1/chats/one/turns", headers: { ...headers, "X-Provider-Key": "example-key" },
    body: JSON.stringify({ action: "answer", operationId: "first", expectedRevision: 0, text: "Опыт",
      selection: { provider: "openai", model: "example" } }) };
  await handler({ ...event, path: "/v1/providers/openai/consent", body: '{"approved":true}' });
  const result = await handler(event);
  assert.equal(JSON.parse(result.body).at(-1).failure, "incomplete");
  assert.equal(calls.length, 1);
  const saved = await handler({ httpMethod: "GET", headers, path: "/v1/chats/one/operations/first" });
  const status = JSON.parse(saved.body);
  assert.deepEqual(status.messages, [{ role: "applicant", text: "Опыт" }]);
  assert.deepEqual(status.usage, { input: 12, incomplete: ["output", "cached"] });
});

test("a provider cannot echo its key into chat history or live deltas", async t => {
  const calls = services(t, () => new Response(
    'data: {"choices":[{"delta":{"content":"Начало example-"}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"key"}}]}\n\n' +
    'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { "Content-Type": "text/event-stream" } },
  ));
  const event = { httpMethod: "POST", path: "/v1/chats/one/turns", headers: { ...headers, "X-Provider-Key": "example-key" },
    body: JSON.stringify({ action: "answer", operationId: "first", expectedRevision: 0, text: "Опыт",
      selection: { provider: "openai", model: "example" } }) };
  await handler({ ...event, path: "/v1/providers/openai/consent", body: '{"approved":true}' });
  const result = await handler(event);
  assert.equal(calls.length, 1);
  assert.ok(!result.body.includes("example-key"));
  assert.ok(!result.body.includes("example-"));
  const saved = await handler({ httpMethod: "GET", headers, path: "/v1/chats/one/operations/first" });
  assert.ok(!saved.body.includes("example-key"));
});

test("six providers stream into one chat, preserve history and report cumulative usage", async t => {
  const calls = services(t);
  let revision = 0;
  for (const [provider, base] of Object.entries(targets)) {
    const key = "test-key-" + provider;
    const model = "example-" + provider;
    const post = (path: string, body: unknown) => handler({ httpMethod: "POST", path,
      headers: { ...headers, "X-Provider-Key": key }, body: JSON.stringify(body) });
    assert.equal((await post("/v1/providers/" + provider + "/consent", { approved: true })).statusCode, 200);
    const turn = { action: "answer", operationId: provider, expectedRevision: revision, text: "Опыт",
      selection: { provider, model } };
    const result = await post("/v1/chats/one/turns", turn);
    assert.equal(result.statusCode, 200);
    const events = JSON.parse(result.body);
    assert.deepEqual(events.map((event: { type: string }) => event.type), ["progress", "delta", "delta", "usage", "done"]);
    assert.deepEqual(events[3].usage, { input: 10, output: 3, cached: 2 });
    assert.equal((await post("/v1/chats/one/turns", turn)).body, result.body);
    revision += 2;
    const count = revision / 2;
    assert.equal(calls.length, count);
    const request = calls.at(-1)!;
    let path = "/chat/completions";
    if (provider === "gemini") path = "/models/" + model + ":streamGenerateContent?alt=sse";
    if (provider === "anthropic") path = "/messages";
    assert.equal(request.url, base + path);
    const credential = request.headers.get("x-goog-api-key") ?? request.headers.get("x-api-key") ??
      request.headers.get("authorization")?.replace("Bearer ", "");
    assert.equal(credential, key);
    const body = await request.text();
    assert.ok(!body.includes(token) && !body.includes(key));
    assert.ok(!JSON.stringify([...request.headers]).includes(token));
    if (provider === "openrouter" || provider === "routerai") {
      assert.equal(JSON.parse(body).provider.allow_fallbacks, false);
    }
    assert.ok(request.url.includes(model) || JSON.parse(body).model === model);
    if (count > 1) assert.ok(body.includes("Привет"));
    const saved = await handler({ httpMethod: "GET", path: "/v1/chats/one/operations/" + provider, headers });
    assert.ok(!saved.body.includes(key));
    const status = JSON.parse(saved.body);
    assert.equal(status.messages.length, revision);
    assert.equal(status.messages.at(-1).text, "Привет");
    assert.deepEqual(status.usage, { input: count * 10, output: count * 3, cached: count * 2, incomplete: [] });
  }
});

test("authenticated catalogs expose limits and consent is shared by provider, independent of model", async t => {
  const calls = services(t);
  const path = "/v1/providers/gemini/";
  const get = (provider: string) => handler({ httpMethod: "GET", path: "/v1/providers/" + provider + "/consent", headers });
  assert.deepEqual(JSON.parse((await get("gemini")).body), { approved: false });
  const post = (action: string, body: unknown) => handler({ httpMethod: "POST", path: path + action,
    headers: { ...headers, "X-Provider-Key": "example-key" }, body: JSON.stringify(body) });
  assert.equal((await post("consent", { approved: false })).statusCode, 400);
  assert.equal((await post("consent", { approved: true })).statusCode, 200);
  assert.deepEqual(JSON.parse((await get("gemini")).body), { approved: true });
  assert.deepEqual(JSON.parse((await get("openai")).body), { approved: false });
  const catalog = await post("models", {});
  assert.deepEqual(JSON.parse(catalog.body), { models: [{ id: "example", inputLimit: 8192, outputLimit: 1024 }] });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://generativelanguage.googleapis.com/v1beta/models");
  assert.equal(calls[0].headers.get("x-goog-api-key"), "example-key");
  assert.equal(calls[0].headers.get("authorization"), null);
});

test("the API rejects model substitution and keeps usage reported before a stream error", async t => {
  const calls = services(t, url => new Response(
    url.includes("anthropic")
      ? 'data: {"type":"message_start","message":{"usage":{"input_tokens":8}}}\n\ndata: {"type":"error"}\n\n'
      : 'data: {"model":"alternative","choices":[{"delta":{"content":"Ответ"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { headers: { "Content-Type": "text/event-stream" } },
  ));
  for (const provider of ["openrouter", "anthropic"]) {
    const event = { httpMethod: "POST", path: "/v1/chats/" + provider + "/turns", headers: { ...headers, "X-Provider-Key": "example-key" },
      body: JSON.stringify({ action: "answer", operationId: "first", expectedRevision: 0, text: "Опыт",
        selection: { provider, model: "example" } }) };
    await handler({ ...event, path: "/v1/providers/" + provider + "/consent", body: '{"approved":true}' });
    const result = await handler(event);
    assert.equal(JSON.parse(result.body).at(-1).type, "error");
    const saved = await handler({ httpMethod: "GET", headers, path: "/v1/chats/" + provider + "/operations/first" });
    const status = JSON.parse(saved.body);
    assert.equal(status.messages.length, 1);
    if (provider === "anthropic") assert.equal(status.usage.input, 8);
  }
  assert.equal(calls.length, 2);
});

test("Chrome refuses transfer, accepts manual models, and retries invalid keys across six providers", async t => {
  const calls = services(t);
  const { browser, panelUrl } = await launchExtension(t);
  const turns: string[] = [];
  const second = await launchExtension(t);
  const intercept = async (route: import("playwright").Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    const input = request.headers();
    if (path === "/v1/pair") return route.fulfill({ json: { token } });
    if (path.endsWith("/turns")) turns.push(path);
    else if (!path.endsWith("/models")) assert.equal(input["x-provider-key"], undefined);
    const result = await handler({ httpMethod: request.method(), path, headers: input, body: request.postData() ?? undefined });
    if (path.endsWith("/turns") && result.statusCode === 200) {
      const events = JSON.parse(result.body);
      return route.fulfill({ contentType: "application/x-ndjson", body: events.map((event: unknown) => JSON.stringify(event)).join("\n") + "\n" });
    }
    return route.fulfill({ status: result.statusCode, contentType: "application/json", body: result.body });
  };
  async function connect(device: typeof second) {
    await device.browser.route(endpoint + "/**", intercept);
    const page = await device.browser.newPage();
    page.setDefaultTimeout(5000);
    await page.goto(device.panelUrl);
    await page.getByLabel("Идентификатор развёртывания").fill(deploymentId);
    await page.getByRole("button", { name: "Проверить подключение" }).click();
    await page.getByLabel("Код сопряжения").fill("a".repeat(96));
    await page.getByRole("button", { name: "Подключить устройство" }).click();
    return page;
  }
  const page = await connect({ browser, panelUrl });
  const other = await connect(second);
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  const provider = page.getByLabel("Провайдер", { exact: true });
  const key = page.getByLabel("API-ключ");
  const model = page.getByLabel("Модель", { exact: true });
  const message = page.getByLabel("Сообщение");
  const save = () => click("Сохранить модель");
  let completed = 0;
  for (const id of Object.keys(targets)) {
    await provider.selectOption(id);
    await key.fill("rejected-key");
    await click("Загрузить модели");
    if (id === "gemini") {
      await model.fill("example");
      await page.getByText(/8192/).last().waitFor();
    } else await page.getByText(/Введите модель вручную/).waitFor();
    await model.fill("model-" + id);
    await save();
    await page.getByText(/текст CV.*Private.*текущий чат/).waitFor();
    await click("Отказаться");
    await page.getByRole("button", { name: "Разрешить" }).waitFor({ state: "hidden" });
    await page.getByText(completed ? "Выбрана модель new-" + Object.keys(targets)[completed - 1] : "Симулятор").waitFor();
    assert.equal(turns.length, completed * 2);
    await save();
    await click("Разрешить");
    await page.getByText("Выбрана модель model-" + id).waitFor();
    await message.fill("Опыт");
    await click("Отправить");
    await page.getByText(/Проверьте API-ключ/).waitFor();
    assert.ok(!await page.getByText("rejected-key").count());
    await key.fill("key-" + id);
    await model.fill("new-" + id);
    await save();
    await page.getByText("Выбрана модель new-" + id).waitFor();
    await click("Повторить");
    await page.getByText("Ответ сохранён").waitFor();
    completed++;
    assert.equal(await page.getByText("Привет", { exact: true }).count(), completed);
    assert.equal(calls.at(-1)!.headers.get("authorization")?.slice(7) ??
      calls.at(-1)!.headers.get("x-goog-api-key") ?? calls.at(-1)!.headers.get("x-api-key"), "key-" + id);
    assert.equal(calls.filter(call => call.method === "POST").length, completed * 2);
    assert.equal(new Set(turns).size, 1);
    await page.reload();
    await page.getByText("Выбрана модель new-" + id).waitFor();
    assert.equal(await model.inputValue(), "new-" + id);
  }
  await other.reload();
  await other.getByText("Симулятор").waitFor();
  await other.getByLabel("Провайдер", { exact: true }).selectOption("openai");
  await other.getByLabel("API-ключ").fill("second-device-key");
  await other.getByLabel("Модель", { exact: true }).fill("second-model");
  await other.getByRole("button", { name: "Сохранить модель" }).click();
  await other.getByText("Выбрана модель second-model").waitFor();
  await page.reload();
  await page.getByText("Выбрана модель new-routerai").waitFor();
  await page.getByLabel("Сообщение").fill("Ещё один ответ");
  await click("Отправить");
  await page.getByText("Ответ сохранён").waitFor();
  const last = calls.at(-1)!;
  assert.equal(last.headers.get("authorization"), "Bearer key-routerai");
  assert.equal((await last.json()).model, "new-routerai");
  assert.equal(new Set(turns).size, 1);
});
