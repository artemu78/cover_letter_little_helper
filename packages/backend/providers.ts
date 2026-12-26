import { isSelection, type Limits, type Event, type Model, type Provider, type Selection, type Usage, type Message } from "@helper/contracts";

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
  readonly notice?: string;
  constructor(failure: NonNullable<Event["failure"]>, notice?: string) {
    super(failure);
    this.failure = failure;
    this.notice = notice;
  }
}

export const providerTimeout = 9000;

async function request(provider: Provider, key: string, path: string, body?: object) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (provider === "anthropic") {
    headers["x-api-key"] = key;
    headers["anthropic-version"] = "2023-06-01";
  } else if (provider === "gemini") headers["x-goog-api-key"] = key;
  else headers.Authorization = "Bearer " + key;

  const response = await fetch(base[provider] + path, {
    method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(providerTimeout),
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

function generation(selection: Selection, messages: Message[], system: string, budget: number) {
  const { provider, model } = selection;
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
      generationConfig: { maxOutputTokens: budget },
    },
  };
  if (provider === "anthropic") return {
    path: "/messages", body: { model, system, messages: history, max_tokens: budget, stream: true },
  };
  return {
    path: "/chat/completions",
    body: {
      model, messages: [{ role: "system", content: system }, ...history],
      stream: true, stream_options: { include_usage: true },
      ...(provider === "openai" ? { max_completion_tokens: budget } : { max_tokens: budget }),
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

interface StreamFrame {
  delta?: string;
  finish?: string;
  ended?: boolean;
  usage?: Record<string, unknown>;
}

function parseFrame(selection: Selection, frame: string): StreamFrame {
  const { provider } = selection;
  const data = JSON.parse(frame);
  if (data.error || data.type === "error") throw new ProviderFailure("provider");
  if (!matchesModel(selection, data.model ?? data.message?.model ?? data.modelVersion)) {
    throw new ProviderFailure("provider");
  }

  if (provider === "anthropic") {
    switch (data.type) {
      case "message_start": return { usage: data.message.usage };
      case "content_block_delta": return { delta: data.delta.type === "text_delta" ? data.delta.text : undefined };
      case "message_delta": return { finish: data.delta.stop_reason, usage: data.usage };
      case "message_stop": return { ended: true };
      default: return {};
    }
  }
  if (provider === "gemini") {
    const candidate = data.candidates?.[0];
    const delta = candidate?.content?.parts?.filter((part: { thought?: boolean }) => !part.thought)
      .map((part: { text?: string }) => part.text).join("");
    return { delta, finish: candidate?.finishReason, usage: data.usageMetadata };
  }
  const choice = data.choices?.[0];
  return { delta: choice?.delta?.content, finish: choice?.finish_reason, usage: data.usage };
}

function completed(provider: Provider, ended: boolean, finish?: string) {
  if (provider === "gemini") return finish === "STOP";
  return ended && ["stop", "STOP", "end_turn", "stop_sequence"].includes(finish ?? "");
}

interface Context {
  cvAnalysis?: boolean;
  limits?: Limits;
  compact?: () => Message[];
}

// Conservative estimate for models without a tokenizer. Count UTF-8 bytes
// and message framing separately from the fixed request overhead.
const overhead = 256;
const estimate = (system: string, messages: Message[]) =>
  Buffer.byteLength(system) + messages.reduce((total, message) => total + Buffer.byteLength(message.text) + 16, 0);

function contextError(limits: Limits, budget: number, input: number) {
  const { contextWindow, inputLimit } = limits;
  const window = contextWindow ? "Контекст модели " + contextWindow + " токенов." : "Лимит контекста неизвестен.";
  const cap = inputLimit ? " Лимит входа " + inputLimit + " токенов." : "";
  const output = limits.outputLimit ? " Лимит ответа " + limits.outputLimit + " токенов." : "";
  const notice = window + cap + output + " Резерв на ответ " + budget + " токенов. По оценке нужно " +
    (input + overhead + budget) + " токенов с учётом ответа и служебных данных. Оценка по размеру текста в байтах. Выберите модель с большим контекстом.";
  return new ProviderFailure("context", notice);
}

async function prepare(system: string, messages: Message[], context: Context, emit: Emit) {
  const { limits = {}, compact } = context;
  const budget = Math.min(1024, limits.outputLimit ?? Infinity);
  const usable = Math.min((limits.contextWindow ?? Infinity) - budget, limits.inputLimit ?? Infinity) - overhead;
  let input = estimate(system, messages);
  if (input >= usable * 0.8 && compact) {
    await emit({ type: "progress", notice: "Использовано 80% доступного контекста или больше. Для следующих запросов я кратко перескажу ранние сообщения. Полная история останется в чате." });
    const shorter = compact();
    const reduced = estimate(system, shorter);
    if (reduced < input) {
      messages = shorter;
      input = reduced;
    }
  }
  if (input > usable) throw contextError(limits, budget, input);
  return { messages, budget, input };
}

async function openStream(selection: Selection, key: string, messages: Message[], system: string, emit: Emit,
  context: Context) {
  const prepared = context.cvAnalysis ? { messages, budget: 8192, input: 0 } : await prepare(system, messages, context, emit);
  const { path, body } = generation(selection, prepared.messages, system, prepared.budget);
  try {
    return await request(selection.provider, key, path, body);
  } catch (error) {
    await emit({ type: "usage", usage: {} });
    if (error instanceof ProviderFailure && error.failure === "context" && !context.cvAnalysis) {
      throw contextError(context.limits ?? {}, prepared.budget, prepared.input);
    }
    throw error;
  }
}

export async function complete(selection: Selection, key: string, messages: Message[], system: string, emit: Emit,
  context: Context = {}) {
  const response = await openStream(selection, key, messages, system, emit, context);
  let text = "";
  let finish: string | undefined;
  let ended = false;
  let usage: Record<string, unknown> = {};
  let sent = 0;
  let last = 0;
  try {
    for await (const frame of frames(response)) {
      if (frame === "[DONE]") {
        ended = selection.provider !== "anthropic" && selection.provider !== "gemini";
        break;
      }
      const update = parseFrame(selection, frame);
      finish = update.finish ?? finish;
      ended = update.ended ?? ended;
      usage = { ...usage, ...update.usage };
      if (!update.delta) continue;
      if (typeof update.delta !== "string" || text.length + update.delta.length > (context.cvAnalysis ? 500000 : 16000)) {
        throw new ProviderFailure("incomplete");
      }
      text += update.delta;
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
    await emit({ type: "usage", usage: reported(selection.provider, usage) });
  }
  if (!text.trim() || !completed(selection.provider, ended, finish)) {
    throw new ProviderFailure("incomplete");
  }
  return text;
}
