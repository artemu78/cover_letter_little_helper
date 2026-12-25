import { isSelection, type Event, type Model, type Provider, type Selection, type Usage, type Message } from "@helper/contracts";

const base = {
  openrouter: "https://openrouter.ai/api/v1",
  openai: "https://api.openai.com/v1",
  anthropic: "https://api.anthropic.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  deepseek: "https://api.deepseek.com",
  routerai: "https://routerai.ru/api/v1",
};

export class ProviderFailure extends Error {
  readonly failure: NonNullable<Event["failure"]>;
  constructor(failure: NonNullable<Event["failure"]>) {
    super(failure);
    this.failure = failure;
  }
}

async function request(provider: Provider, key: string, path: string, body?: object) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (provider === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (provider === "gemini") headers["x-goog-api-key"] = key;
  else headers.Authorization = "Bearer " + key;

  const response = await fetch(base[provider] + path, {
    method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(9000),
  });
  if (!response.ok) {
    if (response.status === 400) {
      const error = await response.json().catch(() => undefined);
      if (error?.error?.code === "context_length_exceeded") throw new ProviderFailure("context");
      throw new ProviderFailure("provider");
    }
    await response.body?.cancel();
    if (response.status === 401 || response.status === 403) throw new ProviderFailure("invalidKey");
    if (response.status === 413) throw new ProviderFailure("context");
    throw new ProviderFailure("provider");
  }
  return response;
}

function limit(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

export async function catalog(provider: Provider, key: string): Promise<Model[]> {
  const response = await request(provider, key, "/models");
  const data = await response.json();
  const models: Model[] = [];
  for (const entry of data.data ?? data.models) {
    const id = provider === "gemini" ? entry.name?.replace(/^models\//, "") : entry.id;
    if (!isSelection({ provider, model: id }) || id.includes(key)) continue;
    if (entry.supportedGenerationMethods && !entry.supportedGenerationMethods.includes("generateContent")) continue;
    if (entry.architecture?.output_modalities && !entry.architecture.output_modalities.includes("text")) continue;
    models.push({
      id,
      contextWindow: limit(entry.context_length ?? entry.context_window ?? entry.top_provider?.context_length),
      inputLimit: limit(entry.inputTokenLimit ?? entry.max_input_tokens),
      outputLimit: limit(entry.outputTokenLimit ?? entry.max_output_tokens ?? entry.max_tokens ??
        entry.top_provider?.max_completion_tokens),
    });
  }
  return models;
}

type Emit = (event: Omit<Event, "chatId" | "operationId" | "sequence">) => Promise<void>;

function generation(selection: Selection, messages: Message[], instructions: string) {
  const { provider, model } = selection;
  const system = "Помоги соискателю подготовить сопроводительное письмо. Отвечай по-русски, не выдумывай опыт. " +
    "Учитывай личные инструкции: " + instructions;
  const history = messages.map(({ role, text }) => ({
    role: role === "applicant" ? "user" : "assistant", content: text,
  }));
  if (provider === "gemini") return {
    path: "/models/" + model + ":streamGenerateContent?alt=sse",
    body: {
      systemInstruction: { parts: [{ text: system }] },
      contents: history.map(({ role, content }) => ({
        role: role === "assistant" ? "model" : role, parts: [{ text: content }],
      })),
      generationConfig: { maxOutputTokens: 1024 },
    },
  };
  if (provider === "anthropic") return {
    path: "/messages", body: { model, system, messages: history, max_tokens: 1024, stream: true },
  };
  return {
    path: "/chat/completions",
    body: {
      model, messages: [{ role: "system", content: system }, ...history],
      stream: true, stream_options: { include_usage: true },
      ...(provider === "openai" ? { max_completion_tokens: 1024 } : { max_tokens: 1024 }),
      ...((provider === "openrouter" || provider === "routerai") && { provider: { allow_fallbacks: false } }),
    },
  };
}

// A provider may split UTF-8 characters, SSE lines and events across arbitrary chunks.
async function* frames(response: Response) {
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
  let pending = "";
  let lines: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      pending += done ? "\n\n" : value;
      const parts = pending.split("\n");
      pending = parts.pop()!;
      for (const part of parts) {
        const line = part.replace(/\r$/, "");
        if (line.startsWith("data:")) lines.push(line.slice(5).trimStart());
        if (!line && lines.length) {
          yield lines.join("\n");
          lines = [];
        }
      }
      if (done) break;
    }
  } finally {
    await reader.cancel();
  }
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

function reported(provider: Provider, usage: Record<string, unknown>): Usage {
  if (provider === "gemini") {
    const output = count(usage.candidatesTokenCount);
    return {
      input: count(usage.promptTokenCount),
      output: output === undefined ? undefined : output + (count(usage.thoughtsTokenCount) ?? 0),
      cached: count(usage.cachedContentTokenCount),
    };
  }
  if (provider === "anthropic") {
    const input = count(usage.input_tokens);
    const cached = count(usage.cache_read_input_tokens);
    return {
      input: input === undefined ? undefined : input + (cached ?? 0) + (count(usage.cache_creation_input_tokens) ?? 0),
      output: count(usage.output_tokens), cached,
    };
  }
  const details = usage.prompt_tokens_details as { cached_tokens?: unknown } | undefined;
  return {
    input: count(usage.prompt_tokens), output: count(usage.completion_tokens),
    cached: count(details?.cached_tokens ?? usage.prompt_cache_hit_tokens),
  };
}

function matchesModel({ provider, model }: Selection, actual: unknown) {
  if (actual === undefined || actual === model) return true;
  if (typeof actual !== "string") return false;
  // A named model may resolve to a dated snapshot of the same model.
  if (provider === "openai") return actual.replace(/-\d{4}-\d{2}-\d{2}$/, "") === model;
  if (provider === "anthropic") return actual.replace(/-\d{8}$/, "") === model;
  return false;
}

// Hold back a possible key prefix until the next chunk rules out a credential echo.
function safeEnd(text: string, key: string) {
  if (text.includes(key)) throw new ProviderFailure("provider");
  for (let size = Math.min(key.length - 1, text.length); size > 0; size--) {
    if (text.endsWith(key.slice(0, size))) return text.length - size;
  }
  return text.length;
}

export async function complete(selection: Selection, key: string, messages: Message[], instructions: string, emit: Emit) {
  const { provider } = selection;
  const { path, body } = generation(selection, messages, instructions);
  const response = await request(provider, key, path, body);
  let text = "";
  let finish: string | undefined;
  let ended = false;
  let usage: Record<string, unknown> = {};
  let sent = 0;
  let last = 0;
  try {
    for await (const frame of frames(response)) {
      if (frame === "[DONE]") {
        if (provider !== "anthropic" && provider !== "gemini") ended = true;
        break;
      }
      const data = JSON.parse(frame);
      if (data.error || data.type === "error") throw new ProviderFailure("provider");
      if (!matchesModel(selection, data.model ?? data.message?.model ?? data.modelVersion)) {
        throw new ProviderFailure("provider");
      }
      let delta: string | undefined;
      if (provider === "anthropic") {
        if (data.type === "message_start") usage = data.message.usage ?? {};
        if (data.type === "content_block_delta" && data.delta.type === "text_delta") delta = data.delta.text;
        if (data.type === "message_delta") {
          finish = data.delta.stop_reason;
          usage = { ...usage, ...data.usage };
        }
        if (data.type === "message_stop") ended = true;
      } else if (provider === "gemini") {
        const candidate = data.candidates?.[0];
        delta = candidate?.content?.parts?.filter((part: { thought?: boolean }) => !part.thought)
          .map((part: { text?: string }) => part.text).join("");
        finish = candidate?.finishReason ?? finish;
        ended = finish === "STOP";
        usage = { ...usage, ...data.usageMetadata };
      } else {
        const choice = data.choices?.[0];
        delta = choice?.delta?.content;
        finish = choice?.finish_reason ?? finish;
        usage = { ...usage, ...data.usage };
      }
      if (!delta) continue;
      if (typeof delta !== "string" || text.length + delta.length > 16000) throw new ProviderFailure("incomplete");
      text += delta;
      const end = safeEnd(text, key);
      // Bound the number of DynamoDB writes for token-at-a-time streams.
      if (end > sent && (!sent || Date.now() - last >= 100)) {
        await emit({ type: "delta", text: text.slice(sent, end) });
        sent = end;
        last = Date.now();
      }
    }
    if (sent < text.length) await emit({ type: "delta", text: text.slice(sent) });
  } finally {
    await emit({ type: "usage", usage: reported(provider, usage) });
  }
  if (!ended || !text.trim() || !["stop", "STOP", "end_turn", "stop_sequence"].includes(finish ?? "")) {
    throw new ProviderFailure("incomplete");
  }
  return text;
}
