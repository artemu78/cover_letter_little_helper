import { randomUUID } from "node:crypto";
import {
  CreateTableCommand, DynamoDBClient, GetItemCommand, PutItemCommand,
  ResourceInUseException, ResourceNotFoundException, ConditionalCheckFailedException,
} from "@aws-sdk/client-dynamodb";
import { isDeploymentId, isOwner } from "@helper/contracts";

const endpoint = "http://dynamodb:8000";
export const owner = process.env.HELPER_AWS_OWNER;
const table = process.env.HELPER_TABLE;
const local = process.env.DYNAMODB_ENDPOINT === endpoint && !owner && !table;
const cloud = process.env.DYNAMODB_ENDPOINT === undefined && isOwner(owner) && !!table && !!process.env.AWS_REGION;
if (!local && !cloud) throw new Error("Explicit deployment configuration required");
export const db = new DynamoDBClient({
  ...(local && {
    endpoint,
    region: "us-east-1",
    credentials: { accessKeyId: "local", secretAccessKey: "local" },
  }),
  maxAttempts: 1,
});
export const TableName = table ?? "Deployment";
// A Unicode code point occupies at most four UTF-8 bytes. Leave room for keys and metadata.
export const chunks = (value: object) => JSON.stringify(value).match(/.{1,90000}/gsu)!;
export const localKey = { name: { S: "local" } };
const Key = localKey;

export const activeDeployment = (id: string) => ({
  TableName, Key, ConditionExpression: "id = :id AND attribute_not_exists(purging)",
  ExpressionAttributeValues: { ":id": { S: id } },
});

export async function deploymentState() {
  const read = new GetItemCommand({ TableName, Key, ConsistentRead: true });
  let result;
  try {
    result = await db.send(read);
  } catch (error) {
    if (!local || !(error instanceof ResourceNotFoundException)) throw error;
    try {
      await db.send(new CreateTableCommand({
        TableName,
        KeySchema: [{ AttributeName: "name", KeyType: "HASH" }],
        AttributeDefinitions: [{ AttributeName: "name", AttributeType: "S" }],
        BillingMode: "PAY_PER_REQUEST",
      }));
    } catch (error_) {
      if (!(error_ instanceof ResourceInUseException)) throw error_;
    }
  }
  if (!result?.Item) {
    try {
      await db.send(new PutItemCommand({
        TableName,
        Item: { ...Key, id: { S: randomUUID() } },
        ConditionExpression: "attribute_not_exists(#name)",
        ExpressionAttributeNames: { "#name": "name" },
      }));
    } catch (error_) {
      if (!(error_ instanceof ConditionalCheckFailedException)) throw error_;
    }
    result = await db.send(read);
  }
  const pending = result.Item?.purging?.S;
  const id = pending ?? result.Item?.id?.S;
  if (!isDeploymentId(id)) throw new Error("Invalid deployment");
  return { id, purging: !!pending, cursor: result.Item?.purgeCursor?.S };
}

export async function deploymentId() {
  const state = await deploymentState();
  if (state.purging) throw new Error("Deletion in progress");
  return state.id;
}
