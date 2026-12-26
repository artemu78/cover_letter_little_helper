import { randomUUID } from "node:crypto";
import {
  type AttributeValue, type TransactWriteItem, ScanCommand, GetItemCommand,
  TransactWriteItemsCommand, TransactionCanceledException,
} from "@aws-sdk/client-dynamodb";
import { db, deploymentState, TableName, localKey } from "./database.ts";
import type { authorize } from "./devices.ts";

type Session = NonNullable<Awaited<ReturnType<typeof authorize>>>;
type RecordItem = Record<string, AttributeValue>;
const key = (name: string) => ({ name: { S: name } });
const remove = (name: string) => ({ Delete: { TableName, Key: key(name) } });

// A transaction may include several large snapshots. Bound the total item size.
function batches(names: string[]) {
  const groups: string[][] = [];
  for (let i = 0; i < names.length; i += 8) groups.push(names.slice(i, i + 8));
  return groups;
}

function scan(cursor?: RecordItem, limit?: number) {
  return db.send(new ScanCommand({
    TableName, ConsistentRead: true, ExclusiveStartKey: cursor, Limit: limit,
    ProjectionExpression: "#name, deploymentId, expires, revision",
    ExpressionAttributeNames: { "#name": "name" },
  }));
}

async function records() {
  const items: RecordItem[] = [];
  let cursor: RecordItem | undefined;
  do {
    const page = await scan(cursor);
    items.push(...page.Items ?? []);
    cursor = page.LastEvaluatedKey;
  } while (cursor);
  return items;
}

async function expire(head: RecordItem, children: string[]) {
  const condition = {
    TableName, Key: key(head.name.S!),
    ConditionExpression: "revision = :revision AND expires <= :now",
    ExpressionAttributeValues: { ":revision": head.revision, ":now": { N: String(Date.now()) } },
  };
  try {
    for (const group of batches(children)) {
      await db.send(new TransactWriteItemsCommand({
        TransactItems: [{ ConditionCheck: condition }, ...group.map(remove)],
      }));
    }
    await db.send(new TransactWriteItemsCommand({ TransactItems: [{ Delete: condition }] }));
  } catch (error) {
    // A concurrent edit extended the deadline, or another sweep removed the chat.
    if (!(error instanceof TransactionCanceledException) ||
        error.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed") throw error;
  }
}

async function sweep() {
  const cutoff = Date.now();
  // Scan pages are not a snapshot. Capture revisions before listing children
  // so a late retry either appears in the second pass or invalidates the guard.
  const heads = (await records()).filter(item =>
    item.name.S!.startsWith("chat#") && Number(item.expires?.N) <= cutoff);
  if (!heads.length) return;
  const items = await records();
  const children = new Map<string, string[]>();
  for (const item of items) {
    const name = item.name.S!;
    const child = /^(?:chat-part|operation)#([^#]+)#/.exec(name);
    if (!child) continue;
    const group = children.get(child[1]) ?? [];
    group.push(name);
    children.set(child[1], group);
  }
  for (const head of heads) {
    await expire(head, children.get(head.name.S!.slice(5)) ?? []);
  }
}

export async function maintain() {
  const state = await deploymentState();
  if (state.purging) await purge(state.id, state.cursor);
  else await sweep();
}

export async function deleted(id: string) {
  const result = await db.send(new GetItemCommand({ TableName, Key: key("deleted#" + id), ConsistentRead: true }));
  return result.Item?.deleted?.BOOL === true;
}

function owned(item: RecordItem, id: string) {
  const name = item.name.S!;
  // Each table holds one deployment. Chat and operation IDs are table-local.
  return /^(?:chat|chat-part|operation)#/.test(name) ||
    (name.startsWith("device#") && item.deploymentId?.S === id) ||
    name === "applicant#" + id || name === "profile#" + id ||
    name.startsWith("profile#" + id + "#") || name.startsWith("consent#" + id + "#");
}

async function purge(id: string, cursor?: string) {
  // A page and its checkpoint commit together. A timed-out invocation can
  // resume at the next page, even if the previous page contained no owned rows.
  do {
    const page = await scan(cursor ? key(cursor) : undefined, 8);
    const next = page.LastEvaluatedKey?.name.S;
    const condition = {
      TableName,
      ConditionExpression: "purging = :id AND attribute_not_exists(id) AND " +
        (cursor ? "purgeCursor = :cursor" : "attribute_not_exists(purgeCursor)"),
      ExpressionAttributeValues: { ":id": { S: id }, ...(cursor && { ":cursor": { S: cursor } }) },
    };
    const writes: TransactWriteItem[] = (page.Items ?? [])
      .filter(item => owned(item, id)).map(item => remove(item.name.S!));
    if (next) {
      writes.push({ Put: { ...condition, Item: { ...localKey, purging: { S: id }, purgeCursor: { S: next } } } });
    } else {
      // Only a completed purge may publish the receipt and enable new writes.
      writes.push(
        { Put: { ...condition, Item: { ...localKey, id: { S: randomUUID() } } } },
        { Put: { TableName, Item: { ...key("deleted#" + id), deleted: { BOOL: true } } } },
      );
    }
    await db.send(new TransactWriteItemsCommand({ TransactItems: writes }));
    cursor = next;
  } while (cursor);
}

export async function erase(session: Session) {
  await db.send(new TransactWriteItemsCommand({ TransactItems: [
    { ConditionCheck: session.access },
    // Older servers reject a deployment with no valid ID, even during rollback.
    { Update: { ...session.guard, UpdateExpression: "SET purging = :id REMOVE id" } },
  ] }));
  await purge(session.deploymentId);
}
