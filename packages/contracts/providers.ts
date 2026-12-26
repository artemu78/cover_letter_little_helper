export const providers = {
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  deepseek: "DeepSeek",
  routerai: "RouterAI",
};
export type Provider = keyof typeof providers;
export const providerRoute = /^\/v1\/providers\/([a-z]+)\/(consent|models)$/;
export const providerPath = (provider: Provider, action: "consent" | "models") =>
  "/v1/providers/" + provider + "/" + action;

export function isProvider(value: unknown): value is Provider {
  return typeof value === "string" && Object.hasOwn(providers, value);
}

export interface Selection {
  provider: Provider;
  model: string;
}

export interface Limits {
  contextWindow?: number;
  inputLimit?: number;
  outputLimit?: number;
}

export interface Model extends Limits {
  id: string;
}

export function isLimits(value: unknown): value is Limits {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.entries(value).every(([name, count]) =>
    ["contextWindow", "inputLimit", "outputLimit"].includes(name) && Number.isSafeInteger(count) && count > 0);
}

export interface Usage {
  input?: number;
  output?: number;
  cached?: number;
}

export function isSelection(value: unknown): value is Selection {
  if (!value || typeof value !== "object") return false;
  const { provider, model } = value as Selection;
  return Object.keys(value).length === 2 && isProvider(provider) && typeof model === "string" &&
    /^\w[\w.:/-]{0,255}$/.test(model) && !model.includes("..") &&
    (provider !== "gemini" || /^[\w.-]+$/.test(model)) &&
    !/^(?:openrouter|routerai)\/auto(?:$|:)/i.test(model) && !/[a-f0-9]{96}/i.test(model);
}

export function isProviderKey(value: unknown): value is string {
  return typeof value === "string" && /^[!-~]{1,2048}$/.test(value) && !/^[a-f0-9]{96}$/i.test(value);
}
