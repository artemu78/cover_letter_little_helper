import { db, deploymentState, owner } from "./database.ts";
import { reportHttpFailure } from "../contracts/diagnostics.ts";
import { deleted, erase } from "./retention.ts";
import { authorize, redeem, writeChecks } from "./devices.ts";
import { conversation, decide, editLetter, createChat, history, restoreChat } from "./conversation.ts";
import { profileRequest } from "./profile.ts";
import { decisionRoute, letterRoute, chatRoute, chatDetail, chatCollection, applicantPath, isDeploymentId, isPreferences, pairPath, providerRoute, profilePaths, isProvider, isProviderKey, type Health, type Event } from "@helper/contracts";
import { consentKey, hasConsent } from "./consent.ts";
import { catalog, ProviderFailure } from "./providers.ts";
import { TransactWriteItemsCommand, TransactionCanceledException } from "@aws-sdk/client-dynamodb";

interface Request {
  httpMethod: string;
  path: string;
  headers: Record<string, string>;
  body?: string;
  emit?: (event: Event) => void;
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
      ...writeChecks(session),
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
  const providerRequest = providerRoute.exec(event.path);
  const detail = chatDetail.exec(event.path);
  const letter = letterRoute.exec(event.path);
  const decision = decisionRoute.exec(event.path);
  if (!decision && !letter && !detail && event.path !== chatCollection && !route && !providerRequest &&
      event.path !== applicantPath && !profilePaths.includes(event.path)) {
    return reply(404, { error: "unknown" });
  }
  const session = await authorize(id, authorization);
  if (!session) return unauthorized();
  if (event.path === chatCollection && event.httpMethod === "GET") return reply(200, await history());
  if (event.path === chatCollection && event.httpMethod === "POST") {
    const result = await createChat(session, body);
    return reply(result.status, result.data);
  }
  if (detail && event.httpMethod === "GET") {
    const result = await restoreChat(detail[1]);
    return reply(result.status, result.data);
  }
  if (decision && event.httpMethod === "POST") {
    const result = await decide(session, decision[1], body, event.headers["x-provider-key"]);
    return reply(result.status, result.data);
  }
  if (decision) return reply(404, { error: "unknown" });
  if (letter) {
    if (event.httpMethod !== "PATCH") return reply(404, { error: "unknown" });
    const result = await editLetter(session, letter[1], body);
    return reply(result.status, result.data);
  }
  if (profilePaths.includes(event.path)) {
    const result = await profileRequest(session, event.httpMethod, event.path, body, event.headers["x-provider-key"]);
    return reply(result.status, result.data);
  }
  if (providerRequest) {
    const [, provider, action] = providerRequest;
    if (!isProvider(provider)) return reply(404, { error: "unknown" });
    if (action === "consent" && event.httpMethod === "GET") {
      return reply(200, { approved: await hasConsent(session, provider) });
    }
    if (event.httpMethod !== "POST") return reply(404, { error: "unknown" });
    if (action === "consent") {
      if (!body || typeof body !== "object" || !("approved" in body) || body.approved !== true) {
        return reply(400, { error: "invalid" });
      }
      await db.send(new TransactWriteItemsCommand({ TransactItems: [
        ...writeChecks(session),
        { Put: { TableName: session.access.TableName, Item: {
          ...consentKey(session, provider), approved: { BOOL: true },
        } } },
      ] }));
      return reply(200, { approved: true });
    }
    const key = event.headers["x-provider-key"];
    if (!isProviderKey(key)) return reply(400, { error: "invalid" });
    try {
      return reply(200, { models: await catalog(provider, key) });
    } catch (error) {
      if (error instanceof ProviderFailure && error.failure === "invalidKey") {
        return reply(422, { error: "invalidKey" });
      }
      return reply(502, { error: "catalogUnavailable" });
    }
  }
  if (route) {
    if (event.httpMethod !== (route[3] ? "GET" : "POST")) return reply(404, { error: "unknown" });
    const attempt = event.headers["x-attempt"];
    const result = await conversation(session, route[1], route[3], body, attempt, event.headers["x-provider-key"], event.emit);
    return reply(result.status, result.data);
  }
  if (event.httpMethod === "DELETE") {
    if (!body || typeof body !== "object" || Object.keys(body).length !== 2 ||
        !("confirm" in body) || body.confirm !== true || !("deploymentId" in body) || body.deploymentId !== id) {
      return reply(400, { error: "confirmationRequired" });
    }
    await erase(session);
    return reply(200, { deleted: true, deploymentId: id });
  }
  if (event.httpMethod === "GET") return reply(200, session.preferences);
  if (event.httpMethod === "PATCH") return updatePreferences(session, body);
  return reply(404, { error: "unknown" });
}

async function healthResponse(id: string, target: string) {
  const health: Health = {
    version: 1, mode: owner ? "aws" : "local", owner, deploymentId: id,
    capabilities: ["health", "interview", "letter"],
  };
  if (target !== id && isDeploymentId(target) && await deleted(target)) {
    return reply(200, { ...health, deploymentId: target, deleted: true });
  }
  return reply(200, health);
}

function failure(error: unknown) {
  if (error instanceof TransactionCanceledException) {
    const reasons = error.CancellationReasons;
    if (reasons?.[0]?.Code === "ConditionalCheckFailed" || reasons?.[1]?.Code === "ConditionalCheckFailed") return unauthorized();
    if (reasons?.some(reason => reason.Code === "ConditionalCheckFailed")) return conflict();
  }
  return reply(503, { error: "unavailable" });
}

async function processRequest(event: Request) {
  try {
    const { id, purging } = await deploymentState();
    if (purging) return reply(503, { error: "unavailable" });
    const input = Object.fromEntries(Object.entries(event.headers).map(([key, value]) => [key.toLowerCase(), value]));
    if (event.httpMethod === "GET" && event.path === "/health") {
      return await healthResponse(id, input["x-deployment-id"]);
    }
    if (input["x-deployment-id"] !== id) return unauthorized();
    let body: unknown;
    try {
      body = JSON.parse(event.body || "null");
    } catch {
      return reply(400, { error: "invalid" });
    }
    return await dispatch({ ...event, headers: input }, id, input.authorization, body);
  } catch (error) {
    return failure(error);
  }
}

export async function handler(event: Request) {
  const result = await processRequest(event);
  reportHttpFailure(event.path, result.statusCode);
  return result;
}
