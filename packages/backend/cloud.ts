import { randomUUID } from "node:crypto";
import { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import { requestLimit, chatRoute, type Event } from "@helper/contracts";
import { handler } from "./handler.ts";
import { reportHttpFailure } from "../contracts/diagnostics.ts";
import { maintain as cleanup } from "./retention.ts";

export async function maintain() {
  try {
    await cleanup();
  } catch {
    throw new Error("Maintenance failed");
  }
}

interface FunctionRequest {
  requestContext: { http: { method: string } };
  rawPath: string;
  headers: Record<string, string>;
  body?: string;
  isBase64Encoded?: boolean;
}

interface Metadata {
  statusCode: number;
  headers: Record<string, string>;
}

declare global {
  var awslambda: {
    streamifyResponse: (fn: (event: FunctionRequest, stream: Writable) => Promise<void>) => unknown;
    HttpResponseStream: { from: (stream: Writable, metadata: Metadata) => Writable };
  };
}

export async function serve(event: FunctionRequest, open: (metadata: Metadata) => Writable) {
  const method = event.requestContext.http.method;
  const path = event.rawPath;
  const body = event.isBase64Encoded && event.body ? Buffer.from(event.body, "base64").toString() : event.body;
  if (body && Buffer.byteLength(body) > requestLimit(path)) {
    reportHttpFailure(path, 413);
    const response = open({ statusCode: 413, headers: { "Cache-Control": "no-store", "Content-Type": "application/json" } });
    response.write(JSON.stringify({ error: "tooLarge" }));
    response.end();
    await finished(response, { cleanup: true });
    return;
  }
  let stream: Writable | undefined;
  let disconnected = false;
  function publish(item: Event, statusCode = 200) {
    // Delivery is best effort. A broken response must never interrupt the durable operation.
    if (disconnected) return;
    try {
      if (!stream) {
        stream = open({ statusCode, headers: {
          "Content-Type": "application/x-ndjson", "Cache-Control": "no-store",
        } });
        stream.on("error", () => { disconnected = true; });
      }
      if (!stream.destroyed) stream.write(JSON.stringify(item) + "\n");
    } catch {
      disconnected = true;
    }
  }

  const result = await handler({
    httpMethod: method, path, body,
    headers: { ...event.headers, "x-attempt": randomUUID() },
    emit: publish,
  });
  if (!stream && method === "POST" && chatRoute.test(path) && result.statusCode < 300) {
    // A replay returns the persisted events without running the graph again.
    for (const item of JSON.parse(result.body) as Event[]) publish(item, result.statusCode);
  }
  if (disconnected || stream?.destroyed) return;
  if (!stream) {
    stream = open({ statusCode: result.statusCode, headers: result.headers });
    stream.write(result.body);
  }
  stream.end();
  await finished(stream, { cleanup: true });
}

export const api = globalThis.awslambda?.streamifyResponse?.(async (event, stream) => {
  try {
    await serve(event, metadata => awslambda.HttpResponseStream.from(stream, metadata));
  } catch {
    // Lambda logs uncaught errors, including the original message and stack.
    throw new Error("API response failed");
  }
});
