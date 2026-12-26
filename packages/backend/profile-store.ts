import {
  GetItemCommand, TransactGetItemsCommand, TransactWriteItemsCommand, type TransactWriteItem,
} from "@aws-sdk/client-dynamodb";
import { emptyProfile, type Profile } from "@helper/contracts";
import { chunks, db, TableName } from "./database.ts";
import type { authorize } from "./devices.ts";

type Session = NonNullable<Awaited<ReturnType<typeof authorize>>>;
const key = (session: Session, part = 0) => ({
  name: { S: "profile#" + session.deploymentId + (part ? "#" + part : "") },
});


export async function readProfile(session: Session): Promise<Profile> {
  const result = await db.send(new GetItemCommand({ TableName, Key: key(session), ConsistentRead: true }));
  const head = result.Item;
  if (!head) return emptyProfile;
  const count = Number(head.parts?.N ?? 1);
  if (count === 1) return JSON.parse(head.data.S!);

  const snapshot = await db.send(new TransactGetItemsCommand({
    TransactItems: Array.from({ length: count }, (_, index) => ({ Get: { TableName, Key: key(session, index) } })),
  }));
  const parts = snapshot.Responses!;
  if (parts[0].Item?.version.N !== head.version.N) throw new Error("Profile changed during read");
  return JSON.parse(parts.map(part => part.Item!.data.S!).join(""));
}

export function profileWrites(session: Session, before: Profile, profile: Profile) {
  const data = chunks(profile);
  if (data.length > 10) return false;
  const items: TransactWriteItem[] = [
    { ConditionCheck: session.access }, { ConditionCheck: session.guard },
    { Put: {
      TableName, Item: {
        ...key(session), version: { N: String(profile.version) }, parts: { N: String(data.length) }, data: { S: data[0] },
      },
      ConditionExpression: before.version ? "version = :base" : "attribute_not_exists(version)",
      ExpressionAttributeValues: before.version ? { ":base": { N: String(before.version) } } : undefined,
    } },
  ];
  for (let index = 1; index < data.length; index++) {
    items.push({ Put: { TableName, Item: { ...key(session, index), data: { S: data[index] } } } });
  }
  const oldCount = chunks(before).length;
  for (let index = data.length; index < oldCount; index++) {
    items.push({ Delete: { TableName, Key: key(session, index) } });
  }
  return items;
}

export async function writeProfile(session: Session, before: Profile, profile: Profile) {
  const items = profileWrites(session, before, profile);
  if (!items) return false;
  await db.send(new TransactWriteItemsCommand({ TransactItems: items }));
  return true;
}
