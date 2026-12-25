import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer as createSocket } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { applicantPath, endpoint, healthPath, isLocalHealth, pairPath } from "../packages/contracts/health.ts";

const address = new URL(endpoint);
const samAddress = new URL("http://127.0.0.1:3300");
let ready = false;
const routes = new Map([
  ["GET " + healthPath, healthPath],
  ["POST " + pairPath, pairPath],
  ["GET " + applicantPath, applicantPath],
  ["PATCH " + applicantPath, applicantPath],
]);

async function forward(request: IncomingMessage, response: ServerResponse, path: string) {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 16384) {
      response.writeHead(413).end();
      return;
    }
    chunks.push(chunk);
  }
  const result = await fetch(samAddress.origin + path, {
    method: request.method,
    headers: {
      "Content-Type": "application/json",
      "X-Deployment-Id": request.headers["x-deployment-id"]?.toString() ?? "",
      ...(path === applicantPath && request.headers.authorization && { Authorization: request.headers.authorization }),
    },
    body: request.method === "GET" ? undefined : Buffer.concat(chunks),
    redirect: "error", signal: AbortSignal.timeout(12000),
  });
  const data = await result.json();
  response.writeHead(result.status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  response.end(JSON.stringify(data));
}

const server = createServer({
  key: readFileSync(".local/key.pem"),
  cert: readFileSync(".local/cert.pem"),
  minVersion: "TLSv1.2",
}, async (request, response) => {
  const path = routes.get(request.method + " " + request.url);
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
    const health = await readSamHealth();
    response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    response.end(JSON.stringify(health));
  } catch {
    response.writeHead(503).end();
  }
});

async function readSamHealth() {
  const response = await fetch(samAddress.origin + healthPath, {
    redirect: "error", signal: AbortSignal.timeout(12000),
  });
  const body: unknown = await response.json();
  if (!response.ok || !isLocalHealth(body)) throw new Error("Invalid health response");
  return body;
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
const sam = spawn("sam", [
  "local", "start-api", "--template", "infra/template.yaml",
  "--host", samAddress.hostname, "--port", samAddress.port, "--container-host", samAddress.hostname,
  "--docker-network", "cover-letter-local", "--skip-pull-image",
  "--parameter-overrides", "Architecture=" + (process.arch === "arm64" ? "arm64" : "x86_64"),
], { env, stdio: "inherit" });
const stopped = once(sam, "exit");
let stopping = false;
const stop = () => {
  stopping = true;
  sam.kill("SIGTERM");
};
process.once("SIGINT", stop);
process.once("SIGTERM", stop);

try {
  for (let attempt = 0; attempt <= 30; attempt++) {
    if (stopping) break;
    if (sam.exitCode !== null || sam.signalCode) throw new Error("SAM stopped");
    try {
      const health = await readSamHealth();
      ready = true;
      console.log(endpoint, "Идентификатор развёртывания", health.deploymentId);
      break;
    } catch (error) {
      if (attempt >= 30) throw error;
      await delay(1000);
    }
  }
  await stopped;
  if (!stopping) throw new Error("SAM stopped unexpectedly");
} finally {
  server.close();
  stop();
  try {
    await stopped;
  } finally {
    compose("down");
  }
}
