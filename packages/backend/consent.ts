import { GetItemCommand } from "@aws-sdk/client-dynamodb";
import type { Provider } from "@helper/contracts";
import { db, TableName } from "./database.ts";
import type { authorize } from "./devices.ts";

type Session = NonNullable<Awaited<ReturnType<typeof authorize>>>;

export function consentKey(session: Session, provider: Provider) {
  return { name: { S: "consent#" + session.deploymentId + "#" + provider } };
}

export async function hasConsent(session: Session, provider: Provider) {
  const result = await db.send(new GetItemCommand({ TableName, Key: consentKey(session, provider), ConsistentRead: true }));
  return result.Item?.approved?.BOOL === true;
}
