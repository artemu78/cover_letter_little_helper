import { createHash, randomBytes, randomUUID } from "node:crypto";
import { GetItemCommand, TransactionCanceledException, TransactWriteItemsCommand, TransactGetItemsCommand, type Update } from "@aws-sdk/client-dynamodb";
import { isCredential } from "@helper/contracts";
import { activeDeployment, db, localKey, TableName } from "./database.ts";

const secret = () => randomBytes(32).toString("hex");
const verifier = (value: string) => ({ S: createHash("sha256").update(value).digest("hex") });
const deviceKey = (deviceId: string) => ({ name: { S: "device#" + deviceId } });

async function writeDevice(id: string, update: Update) {
  await db.send(new TransactWriteItemsCommand({
    TransactItems: [{ ConditionCheck: activeDeployment(id) }, { Update: update }],
  }));
}

type DeviceCommand = { action: "pair"; label: string } | { action: "rotate" | "revoke"; deviceId: string };

export async function manageDevice(deploymentId: string, command: DeviceCommand) {
  const creating = command.action === "pair";
  const deviceId = creating ? randomBytes(16).toString("hex") : command.deviceId;
  if (!/^[a-f0-9]{32}$/.test(deviceId)) throw new Error("Invalid device");
  const values = { ":id": { S: deploymentId }, ":generation": { S: randomUUID() } };
  const device = {
    TableName, Key: deviceKey(deviceId),
    ConditionExpression: "deploymentId = :id",
  };
  if (command.action === "revoke") {
    await writeDevice(deploymentId, {
      ...device,
      UpdateExpression: "SET generation = :generation REMOVE codeHash, expiresAt, tokenHash, reviewKey",
      ExpressionAttributeValues: values,
    });
    return { deviceId };
  }
  const code = deviceId + secret();
  const expiresAt = Date.now() + 5 * 60_000;
  await writeDevice(deploymentId, {
    ...device,
    ConditionExpression: creating ? "attribute_not_exists(#name)" : device.ConditionExpression,
    UpdateExpression: "SET deploymentId = :id, generation = :generation, codeHash = :code, expiresAt = :expiry" +
      (creating ? ", deviceLabel = :label" : "") + " REMOVE tokenHash, reviewKey",
    ExpressionAttributeNames: creating ? { "#name": "name" } : undefined,
    ExpressionAttributeValues: {
      ...values, ":code": verifier(code), ":expiry": { N: String(expiresAt) },
      ...(creating && { ":label": { S: command.label } }),
    },
  });
  return { deviceId, code, expiresAt };
}

export async function redeem(deploymentId: string, code: unknown) {
  if (!isCredential(code)) return;
  const deviceId = code.slice(0, 32);
  const token = deviceId + secret();
  try {
    await writeDevice(deploymentId, {
      TableName, Key: deviceKey(deviceId),
      ConditionExpression: "deploymentId = :id AND codeHash = :code AND expiresAt > :now",
      UpdateExpression: "SET tokenHash = :token REMOVE codeHash, expiresAt",
      ExpressionAttributeValues: {
        ":id": { S: deploymentId }, ":code": verifier(code), ":now": { N: String(Date.now()) },
        ":token": verifier(token),
      },
    });
    return token;
  } catch (error) {
    if (!(error instanceof TransactionCanceledException) ||
        !error.CancellationReasons?.some(reason => reason.Code === "ConditionalCheckFailed")) throw error;
  }
}

export async function authorize(deploymentId: string, authorization: string | undefined) {
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
  if (!isCredential(token)) return;
  const device = { TableName, Key: deviceKey(token.slice(0, 32)) };
  const applicant = { TableName, Key: { name: { S: "applicant#" + deploymentId } } };
  const result = await db.send(new TransactGetItemsCommand({
    TransactItems: [{ Get: device }, { Get: applicant }, { Get: { TableName, Key: localKey } }],
  }));
  const local = result.Responses?.[2]?.Item;
  if (local?.id.S !== deploymentId || local.purging?.BOOL) return;
  const record = result.Responses?.[0]?.Item;
  const hash = verifier(token);
  if (record?.deploymentId?.S !== deploymentId || !record.generation?.S || record.tokenHash?.S !== hash.S) return;
  const preferences = result.Responses?.[1]?.Item;
  return {
    deploymentId,
    guard: activeDeployment(deploymentId),
    reviewKey: record.reviewKey?.S,
    applicant,
    preferences: { version: Number(preferences?.revision?.N ?? 0), instructions: preferences?.instructions?.S ?? "" },
    access: {
      ...device,
      ConditionExpression: "deploymentId = :id AND generation = :generation AND tokenHash = :token",
      ExpressionAttributeValues: {
        ":id": { S: deploymentId }, ":generation": record.generation, ":token": hash,
      },
    },
  };
}

export function writeChecks(session: NonNullable<Awaited<ReturnType<typeof authorize>>>) {
  return [{ ConditionCheck: session.access }, { ConditionCheck: session.guard }];
}

// Existing devices acquire a server-only key on their first preview.
// Concurrent previews must sign with the same persisted key.
export async function previewKey(session: NonNullable<Awaited<ReturnType<typeof authorize>>>) {
  if (session.reviewKey) return session.reviewKey;
  await writeDevice(session.deploymentId, {
    ...session.access,
    UpdateExpression: "SET reviewKey = if_not_exists(reviewKey, :key)",
    ExpressionAttributeValues: { ...session.access.ExpressionAttributeValues, ":key": { S: secret() } },
  });
  const result = await db.send(new GetItemCommand({ TableName, Key: session.access.Key, ConsistentRead: true }));
  const key = result.Item?.reviewKey?.S;
  if (!key) throw new Error("Missing preview signing key");
  return key;
}
