import assert from "node:assert/strict";
import { test } from "node:test";
import { Writable } from "node:stream";
import { DynamoDBClient, GetItemCommand, TransactGetItemsCommand, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import { createHash } from "node:crypto";

const deploymentId = crypto.randomUUID();
const owner = "123456789012";
const token = "b".repeat(96);
const table = "test-deployment";

test("the Function URL streams committed events and recovers after a disconnect", async t => {
  delete process.env.DYNAMODB_ENDPOINT;
  process.env.HELPER_AWS_OWNER = owner;
  process.env.HELPER_TABLE = table;
  process.env.AWS_REGION = "us-east-1";
  const records = new Map<string, unknown>([
    ["local", { id: { S: deploymentId } }],
    ["device#" + token.slice(0, 32), {
      deploymentId: { S: deploymentId }, generation: { S: "one" },
      tokenHash: { S: createHash("sha256").update(token).digest("hex") },
    }],
  ]);
  t.mock.method(DynamoDBClient.prototype, "send", async (command: unknown) => {
    if (command instanceof GetItemCommand) {
      assert.equal(command.input.TableName, table);
      return { Item: records.get(command.input.Key!.name.S!) };
    }
    if (command instanceof TransactGetItemsCommand) {
      return { Responses: command.input.TransactItems!.map(({ Get }) => {
        assert.equal(Get!.TableName, table);
        return { Item: records.get(Get!.Key!.name.S!) };
      }) };
    }
    assert.ok(command instanceof TransactWriteItemsCommand);
    for (const { Put } of command.input.TransactItems!) {
      if (Put) records.set(Put.Item!.name.S!, Put.Item);
    }
    return {};
  });
  const { serve } = await import("../packages/backend/cloud.ts");
  const logs: unknown[][] = [];
  t.mock.method(console, "error", (...args: unknown[]) => logs.push(args));
  const headers = { "x-deployment-id": deploymentId, authorization: "Bearer " + token,
    referer: "https://example.org/privateMarker" };
  async function invoke(path: string, body?: string, disconnect = false, expectedStatus = 200) {
    let output = "";
    let status = 0;
    const response = new Writable({ write(chunk, _, callback) {
      output += chunk.toString();
      if (disconnect) {
        response.destroy();
        progress();
      }
      callback();
    } });
    await serve({
      requestContext: { http: { method: body ? "POST" : "GET" } },
      rawPath: path, headers, body,
    }, metadata => {
      // Lambda sends the status and headers on the first write, before end().
      const write = response.write.bind(response);
      response.write = (chunk: string) => {
        status = metadata.statusCode;
        return write(chunk);
      };
      return response;
    });
    assert.equal(status, expectedStatus);
    return output;
  }
  const health = JSON.parse(await invoke("/health"));
  assert.deepEqual(health, { version: 1, mode: "aws", owner, deploymentId, capabilities: ["health", "interview", "letter"] });
  await invoke("/v1/pair", "privateMarker".repeat(1400), false, 413);
  await invoke("/v1/pair", '{"code":"privateMarker"}', false, 401);
  await invoke("/v1/chats/privateMarker", undefined, false, 404);
  assert.deepEqual(logs, [
    [{ operation: "pair", status: 413 }],
    [{ operation: "pair", status: 401 }],
    [{ operation: "chat", status: 404 }],
  ]);
  const operationId = crypto.randomUUID();
  const turn = JSON.stringify({ action: "answer", text: "Опыт", expectedRevision: 0, operationId });
  const path = "/v1/chats/legacy";
  let progress!: () => void;
  const delivered = new Promise<void>(resolve => { progress = resolve; });
  const first = invoke(path + "/turns", turn, true);
  await delivered;
  const pending = await invoke(path + "/turns", turn, false, 202);
  assert.equal(JSON.parse(pending).type, "progress");
  assert.equal(JSON.parse(await first).type, "progress");
  const status = JSON.parse(await invoke(path + "/operations/" + operationId));
  assert.equal(status.calls, 1);
  assert.equal(status.events.at(-1).type, "done");
  const replay = await invoke(path + "/turns", turn);
  assert.deepEqual(replay.trim().split("\n").map(line => JSON.parse(line)), status.events);
});
