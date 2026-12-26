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
  const headers = { "x-deployment-id": deploymentId, authorization: "Bearer " + token };
  async function invoke(path: string, body?: string, disconnect = false) {
    let output = "";
    let status = 0;
    const response = new Writable({ write(chunk, _, callback) {
      output += chunk.toString();
      if (disconnect) response.destroy();
      callback();
    } });
    await serve({
      requestContext: { http: { method: body ? "POST" : "GET" } },
      rawPath: path, headers, body,
    }, metadata => {
      status = metadata.statusCode;
      return response;
    });
    assert.equal(status, 200);
    return output;
  }
  const health = JSON.parse(await invoke("/health"));
  assert.deepEqual(health, { version: 1, mode: "aws", owner, deploymentId, capabilities: ["health", "interview", "letter"] });
  const operationId = crypto.randomUUID();
  const turn = JSON.stringify({ action: "answer", text: "Опыт", expectedRevision: 0, operationId });
  const path = "/v1/chats/legacy";
  const first = await invoke(path + "/turns", turn, true);
  assert.equal(JSON.parse(first).type, "progress");
  const status = JSON.parse(await invoke(path + "/operations/" + operationId));
  assert.equal(status.calls, 1);
  assert.equal(status.events.at(-1).type, "done");
  const replay = await invoke(path + "/turns", turn);
  assert.deepEqual(replay.trim().split("\n").map(line => JSON.parse(line)), status.events);
});
