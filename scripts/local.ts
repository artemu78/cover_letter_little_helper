import { execFile, execFileSync, spawn } from "node:child_process";
import { promisify } from "node:util";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createSocket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { reportHttpFailure, reportTurnFailure } from "../packages/contracts/diagnostics.ts";
import { requestLimit, profilePath, previewPath, approvePath, exportPath } from "../packages/contracts/health.ts";
import { decisionRoute, chatCollection, chatDetail, letterRoute, chatRoute, operationPath, providerRoute, type Status, type Event, applicantPath, endpoint, healthPath, isLocalHealth, pairPath } from "../packages/contracts/health.ts";

const address = new URL(endpoint);
const samAddress = new URL("http://127.0.0.1:3300");
let ready = false;
const routes = new Map([
  ["GET " + chatCollection, chatCollection],
  ["POST " + chatCollection, chatCollection],
  ["GET " + healthPath, healthPath],
  ["POST " + pairPath, pairPath],
  ["GET " + applicantPath, applicantPath],
  ["PATCH " + applicantPath, applicantPath],
  ["DELETE " + applicantPath, applicantPath],
  ["GET " + profilePath, profilePath],
  ["PATCH " + profilePath, profilePath],
  ["GET " + exportPath, exportPath],
  ["POST " + previewPath, previewPath],
  ["POST " + approvePath, approvePath],
]);

function samPath(method: string, url: string) {
  const provider = providerRoute.exec(url);
  if (provider && (method === "POST" || (method === "GET" && provider[2] === "consent"))) return url;
  if (method === "GET" && chatDetail.test(url)) return url;
  if (method === "PATCH" && letterRoute.test(url)) return url;
  if (method === "POST" && decisionRoute.test(url)) return url;
  const route = chatRoute.exec(url);
  if (!route) return routes.get(method + " " + url);
  const chatId = encodeURIComponent(route[1]);
  if (method === "POST" && !route[3]) return "/v1/chats/" + chatId + "/turns";
  if (method === "GET" && route[3]) return operationPath(chatId, encodeURIComponent(route[3]));
}

async function forward(request: IncomingMessage, response: ServerResponse, path: string) {
  const chunks: Buffer[] = [];
  let size = 0;
  const limit = requestLimit(path);
  for await (const chunk of request) {
    size += chunk.length;
    if (size > limit) {
      response.writeHead(413).end();
      return;
    }
    chunks.push(chunk);
  }
  const headers = {
    "X-Attempt": crypto.randomUUID(),
    "Content-Type": "application/json",
    "X-Deployment-Id": request.headers["x-deployment-id"]?.toString() ?? "",
    ...(path !== pairPath && request.headers.authorization && { Authorization: request.headers.authorization }),
  };
  const body = Buffer.concat(chunks);
  const target = new URL(samAddress);
  target.pathname = path;
  const result = fetch(target, {
    method: request.method,
    headers: {
      ...headers,
      ...(request.method === "POST" && (chatRoute.test(path) || decisionRoute.test(path) || path.endsWith("/models") || path === previewPath) &&
        request.headers["x-provider-key"] && { "X-Provider-Key": request.headers["x-provider-key"].toString() }),
    },
    body: request.method === "GET" ? undefined : body,
    redirect: "error", signal: AbortSignal.timeout(25000),
  });
  const route = chatRoute.exec(path);
  if (route && request.method === "POST") {
    let operationId;
    try { operationId = JSON.parse(body.toString()).operationId; } catch {}
    if (typeof operationId === "string" && /^[\w-]{1,64}$/.test(operationId)) {
      const status = new URL(samAddress);
      status.pathname = operationPath(encodeURIComponent(route[1]), encodeURIComponent(operationId));
      return stream(response, result, status, headers);
    }
  }
  const reply = await result;
  response.writeHead(reply.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(await reply.json()));
}

// SAM buffers Lambda responses. Read committed events while the original invocation runs.
async function stream(response: ServerResponse, result: Promise<Response>, statusUrl: URL, headers: Record<string, string>) {
  let sent = 0;
  function send(events: Event[]) {
    if (response.destroyed) return;
    if (!sent) response.writeHead(200, { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" });
    for (const event of events.slice(sent)) {
      if (event.type === "error") reportTurnFailure(event.failure);
      response.write(JSON.stringify(event) + "\n");
    }
    sent = events.length;
  }
  const pollStatus = () => fetch(statusUrl, {
    headers, redirect: "error", signal: AbortSignal.timeout(4000),
  });
  const finished = result.then(reply => reply, () => null);
  while (!response.destroyed) {
    const reply = await Promise.race([finished, delay(350, undefined)]);
    if (reply !== undefined) break;
    const poll = await pollStatus();
    if (poll.ok) {
      const status = await poll.json() as Status;
      if (status.attempt === headers["X-Attempt"]) send(status.events);
    }
  }
  const reply = await finished;
  // The finish listener covers failures sent as HTTP errors. After progress
  // or a disconnect, only the upstream result can identify the failure.
  if (!reply?.ok && (sent || response.destroyed)) {
    if (reply) console.error({ operation: "turn", status: reply.status });
    else console.error({ operation: "turn", failure: "transport" });
  }
  if (response.destroyed) return;
  if (reply?.status === 202) {
    send(await reply.json() as Event[]);
    const deadline = Date.now() + 25000;
    while (!response.destroyed && Date.now() < deadline) {
      await delay(500);
      const poll = await pollStatus();
      if (!poll.ok) {
        console.error({ operation: "operation", status: poll.status });
        break;
      }
      const status = await poll.json() as Status;
      send(status.events);
      if (["done", "error"].includes(status.events.at(-1)!.type)) break;
    }
  } else if (reply?.ok) send(await reply.json() as Event[]);
  else if (!sent) {
    response.writeHead(reply?.status ?? 503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    return response.end(reply ? await reply.text() : JSON.stringify({ error: "unavailable" }));
  }
  response.end();
}

const server = createServer({
  key: readFileSync(".local/key.pem"),
  cert: readFileSync(".local/cert.pem"),
  minVersion: "TLSv1.2",
}, async (request, response) => {
  const path = samPath(request.method ?? "", request.url ?? "");
  response.once("finish", () => reportHttpFailure(path ?? "", response.statusCode));
  if (!path || request.headers.host !== address.host) {
    response.writeHead(404).end();
    return;
  }
  if (!ready) {
    response.writeHead(503).end();
    return;
  }
  try {
    if (path !== healthPath) return await forward(request, response, path);
    const health = await readSamHealth(request.headers["x-deployment-id"]?.toString());
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(health));
  } catch {
    if (response.headersSent) {
      console.error({ operation: "turn", failure: "transport" });
      response.destroy();
    }
    else response.writeHead(503).end();
  }
});

async function readSamHealth(target?: string) {
  const response = await fetch(samAddress.origin + healthPath, {
    headers: target ? { "X-Deployment-Id": target } : {},
    redirect: "error", signal: AbortSignal.timeout(12000),
  });
  const body: unknown = await response.json();
  if (!response.ok || !isLocalHealth(body)) throw new Error("Invalid health response");
  return body;
}

// Run maintenance on the private network without exposing an HTTP route.
async function maintain() {
  await promisify(execFile)("docker", [
    "run", "--rm", "--network", "cover-letter-local", "-e", "DYNAMODB_ENDPOINT=http://dynamodb:8000",
    "-v", process.cwd() + "/dist/owner:/app:ro", "node:22-slim", "node", "/app/owner.mjs", "maintain",
  ], { env, timeout: 25000 });
}

const env = {
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin",
  HOME: process.env.HOME,
  DOCKER_HOST: process.env.DOCKER_HOST,
  AWS_ACCESS_KEY_ID: "local",
  AWS_SECRET_ACCESS_KEY: "local",
  AWS_DEFAULT_REGION: "us-east-1",
  AWS_CONFIG_FILE: "/dev/null",
  AWS_SHARED_CREDENTIALS_FILE: "/dev/null",
  AWS_EC2_METADATA_DISABLED: "true",
  SAM_CLI_TELEMETRY: "0",
  NO_PROXY: "127.0.0.1,localhost,dynamodb",
};

function compose(action: "up" | "down") {
  const args = action === "up" ? ["up", "-d"] : ["down"];
  execFileSync("docker", ["compose", "-f", "infra/compose.yaml", ...args], { env, stdio: "inherit" });
}

// Reserve the only public port before touching the shared Docker project.
server.listen(Number(address.port), address.hostname);
await once(server, "listening");
// Fail before probing /health if another process already owns SAM's port.
const probe = createSocket();
probe.listen(Number(samAddress.port), samAddress.hostname);
await once(probe, "listening");
probe.close();
await once(probe, "close");

compose("up");
// SAM's access log contains raw paths, and its runtime can print request data.
// Only the proxy's fixed diagnostic labels reach the terminal.
const sam = spawn("sam", [
  "local", "start-api", "--template", "infra/template.yaml",
  "--host", samAddress.hostname, "--port", samAddress.port, "--container-host", samAddress.hostname,
  "--docker-network", "cover-letter-local", "--skip-pull-image",
  "--parameter-overrides", "Architecture=" + (process.arch === "arm64" ? "arm64" : "x86_64"),
], { env, stdio: "ignore" });
const stopped = once(sam, "exit");
let stopping = false;
const stop = () => {
  stopping = true;
  sam.kill("SIGTERM");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

let timer: ReturnType<typeof setTimeout> | undefined;
async function periodicMaintenance() {
  try {
    await maintain();
  } catch {
    console.error("Очистка не завершена. Повторим через минуту.");
  }
  if (!stopping) timer = setTimeout(periodicMaintenance, 60000);
}

try {
  for (let attempt = 0; attempt <= 30; attempt++) {
    if (stopping) break;
    if (sam.exitCode !== null || sam.signalCode) throw new Error("SAM stopped");
    try {
      await maintain();
      const health = await readSamHealth();
      ready = true;
      timer = setTimeout(periodicMaintenance, 60000);
      console.log("Идентификатор развёртывания", health.deploymentId);
      break;
    } catch {
      if (attempt >= 30) throw new Error("Local health check failed");
      await delay(1000);
    }
  }
  await stopped;
  if (!stopping) throw new Error("SAM stopped unexpectedly");
} finally {
  clearTimeout(timer);
  server.close();
  stop();
  try {
    await stopped;
  } finally {
    compose("down");
  }
}
