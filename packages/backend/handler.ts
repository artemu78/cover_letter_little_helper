import { db, deploymentId } from "./database.ts";
import { authorize, redeem } from "./devices.ts";
import { conversation } from "./conversation.ts";
import { chatRoute, applicantPath, isPreferences, pairPath, type Health } from "@helper/contracts";
import { TransactWriteItemsCommand, TransactionCanceledException } from "@aws-sdk/client-dynamodb";

interface Request {
  httpMethod: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
}

const headers = { "Content-Type": "application/json", "Cache-Control": "no-store" };
const reply = (statusCode: number, data: unknown) => ({ statusCode, headers, body: JSON.stringify(data) });
const unauthorized = () => reply(401, { error: "unauthorized" });
const conflict = () => reply(409, { error: "conflict" });

async function updatePreferences(session: NonNullable<Awaited<ReturnType<typeof authorize>>>, body: unknown) {
  if (!isPreferences(body)) return reply(400, { error: "invalid" });
  const { version, instructions } = body;
  if (version !== session.preferences.version) return conflict();
  // Rotation or revocation between the read and commit must invalidate the entire write.
  await db.send(new TransactWriteItemsCommand({
    TransactItems: [
      { ConditionCheck: session.access },
      { Update: {
        ...session.applicant,
        ConditionExpression: version === 0 ? "attribute_not_exists(revision)" : "revision = :version",
        UpdateExpression: "SET revision = :next, instructions = :instructions",
        ExpressionAttributeValues: {
          ...(version > 0 && { ":version": { N: String(version) } }),
          ":next": { N: String(version + 1) }, ":instructions": { S: instructions },
        },
      } },
    ],
  }));
  return reply(200, { version: version + 1, instructions });
}

async function dispatch(event: Request, id: string, authorization: string | undefined, body: unknown) {
  if (event.httpMethod === "POST" && event.path === pairPath) {
    const code = body && typeof body === "object" && "code" in body ? body.code : undefined;
    const token = await redeem(id, code);
    return token ? reply(200, { token }) : unauthorized();
  }
  const route = chatRoute.exec(event.path);
  if (!route && event.path !== applicantPath) return reply(404, { error: "unknown" });
  const session = await authorize(id, authorization);
  if (!session) return unauthorized();
  if (route) {
    if (event.httpMethod !== (route[3] ? "GET" : "POST")) return reply(404, { error: "unknown" });
    const attempt = event.headers["X-Attempt"] ?? event.headers["x-attempt"];
    const result = await conversation(session.access, route[1], route[3], body, attempt);
    return reply(result.status, result.data);
  }
  if (event.httpMethod === "GET") return reply(200, session.preferences);
  if (event.httpMethod === "PATCH") return updatePreferences(session, body);
  return reply(404, { error: "unknown" });
}

export async function handler(event: Request) {
  try {
    const id = await deploymentId();
    if (event.httpMethod === "GET" && event.path === "/health") {
      const health: Health = { version: 1, mode: "local", deploymentId: id, capabilities: ["health"] };
      return reply(200, health);
    }
    const input = Object.fromEntries(Object.entries(event.headers).map(([key, value]) => [key.toLowerCase(), value]));
    if (input["x-deployment-id"] !== id) return unauthorized();
    let body: unknown;
    try {
      body = JSON.parse(event.body || "null");
    } catch {
      return reply(400, { error: "invalid" });
    }
    return await dispatch(event, id, input.authorization, body);
  } catch (error) {
    if (error instanceof TransactionCanceledException) {
      const reasons = error.CancellationReasons;
      if (reasons?.[0]?.Code === "ConditionalCheckFailed") return unauthorized();
      if (reasons?.some(reason => reason.Code === "ConditionalCheckFailed")) return conflict();
    }
    return reply(503, { error: "unavailable" });
  }
}
