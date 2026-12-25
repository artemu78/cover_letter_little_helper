import { randomUUID } from "node:crypto";
import {
  CreateTableCommand, DynamoDBClient, GetItemCommand, PutItemCommand,
  ResourceInUseException, ResourceNotFoundException, ConditionalCheckFailedException,
} from "@aws-sdk/client-dynamodb";
import { isDeploymentId, type Health } from "@helper/contracts";

const endpoint = "http://dynamodb:8000";
if (process.env.DYNAMODB_ENDPOINT !== endpoint) throw new Error("Local DynamoDB required");
const db = new DynamoDBClient({
  endpoint,
  region: "us-east-1",
  credentials: { accessKeyId: "local", secretAccessKey: "local" },
  maxAttempts: 1,
});
const TableName = "Deployment";
const Key = { name: { S: "local" } };

async function deploymentId() {
  const read = new GetItemCommand({ TableName, Key, ConsistentRead: true });
  let result;
  try {
    result = await db.send(read);
  } catch (error) {
    if (!(error instanceof ResourceNotFoundException)) throw error;
    try {
      await db.send(new CreateTableCommand({
        TableName,
        KeySchema: [{ AttributeName: "name", KeyType: "HASH" }],
        AttributeDefinitions: [{ AttributeName: "name", AttributeType: "S" }],
        BillingMode: "PAY_PER_REQUEST",
      }));
    } catch (conflict) {
      if (!(conflict instanceof ResourceInUseException)) throw conflict;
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
    } catch (conflict) {
      if (!(conflict instanceof ConditionalCheckFailedException)) throw conflict;
    }
    result = await db.send(read);
  }
  const id = result.Item?.id?.S;
  if (!isDeploymentId(id)) throw new Error("Invalid deployment");
  return id;
}

export async function handler() {
  const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
  try {
    const health: Health = {
      version: 1, mode: "local", deploymentId: await deploymentId(), capabilities: ["health"],
    };
    return { statusCode: 200, headers, body: JSON.stringify(health) };
  } catch {
    return { statusCode: 503, headers, body: '{"error":"unavailable"}' };
  }
}
