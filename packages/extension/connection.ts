import {
  applicantPath, endpoint, healthPath, isCredential, isDeploymentId, isHealth, isOwner, isAwsEndpoint,
  isPreferences, pairPath, type Preferences, type Selection, type Limits, type Model, type Provider, providerPath,
  isProviderKey, isLimits, isSelection, profilePath, previewPath, approvePath, chatsPath, chatDetail,
} from "@helper/contracts";

import { clearOriginals } from "./cv-store.ts";
import { reportExtensionError } from "./diagnostics.ts";

const storage = chrome.storage.local;
export interface Target {
  origin: string;
  id: string;
  owner?: string;
}

export const key = (target: Target) => target.origin + "/" + target.id;
// Preserve existing local CV, history and draft keys.
export const scope = (target: Target) => target.origin === endpoint ? target.id : key(target);
export function pastedFor(name: string, target: Target) {
  const [prefix, tabId, ...deployment] = name.split("/");
  return prefix === "pasted" && !!tabId && deployment.join("/") === scope(target);
}

const selected = endpoint + "/selected";
export class ConnectionError extends Error {}

async function restrictStorage() {
  try {
    await storage.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  } catch {
    throw new ConnectionError("Не удалось открыть хранилище расширения.");
  }
}

export async function savedTarget(): Promise<Target | undefined> {
  await restrictStorage();
  const value = (await storage.get(selected))[selected];
  if (isDeploymentId(value)) return { origin: endpoint, id: value };
  if (value && typeof value === "object" && "origin" in value && "id" in value && "owner" in value &&
      isAwsEndpoint(value.origin) && isDeploymentId(value.id) && isOwner(value.owner)) {
    return { origin: value.origin, id: value.id, owner: value.owner };
  }
}

export function selectTarget(target: Target) {
  return navigator.locks.request(selected, () => storage.set({
    [selected]: target.origin === endpoint ? target.id : target,
  }));
}

export async function fetchTarget(target: Target, path: string, options: RequestInit = {}) {
  try {
    const response = await fetch(target.origin + path, {
      ...options, credentials: "omit", redirect: "error", cache: "no-store",
      signal: options.signal ?? AbortSignal.timeout(15000),
    });
    // A missing operation during recovery is an expected polling result.
    if (!response.ok && response.status !== 404) reportExtensionError("panel.http");
    return response;
  } catch (error) {
    reportExtensionError("panel.network");
    throw error;
  }
}

async function request(target: Target, path: string, options: RequestInit = {}) {
  const response = await fetchTarget(target, path, options);
  if (response.status === 401 && path !== healthPath) return null;
  if (response.status === 413) throw new ConnectionError("Слишком большой объём данных. Сократите текст профиля.");
  if (response.status === 400 && (path === profilePath || path === approvePath)) {
    throw new ConnectionError("Проверьте значения фактов, решения по изменениям и связанные истории.");
  }
  if (response.status === 403) throw new ConnectionError("Подтвердите передачу данных провайдеру в настройках модели.");
  if (response.status === 409 && path !== applicantPath) {
    throw new ConnectionError("Профиль изменился. Загрузите актуальную версию и проверьте изменения заново.");
  }
  if (response.status === 502 && path === previewPath) {
    throw new ConnectionError("Не удалось получить профиль. Проверьте модель и повторите анализ вручную.");
  }
  if (response.status === 422) throw new ConnectionError("Проверьте API-ключ провайдера.");
  if (response.status === 409) throw new ConnectionError("Настройки изменились на другом устройстве. Проверьте подключение, чтобы загрузить новую версию.");
  if (!response.ok) throw new Error(`Request failed with HTTP ${response.status}`);
  try {
    const body: unknown = await response.json();
    if (!body || typeof body !== "object") throw new Error("Expected a JSON object");
    return body;
  } catch (error) {
    reportExtensionError("panel.response");
    throw error;
  }
}

export async function profileRequest<T>(target: Target, token: string, path: string, body?: unknown, apiKey?: string) {
  await verify(target);
  const writeMethod = path === profilePath ? "PATCH" : "POST";
  const result = await request(target, path, {
    method: body === undefined ? "GET" : writeMethod,
    headers: {
      "Content-Type": "application/json", "X-Deployment-Id": target.id, Authorization: "Bearer " + token,
      ...(apiKey && { "X-Provider-Key": apiKey }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!result) throw new ConnectionError("Доступ отклонён. Проверьте подключение.");
  return result as T;
}

export class DeletedDeployment extends ConnectionError {}

// Called only after a verified history read. An omitted chat can still be live
// if another device renewed it while history was being scanned.
export async function confirmedExpired(target: Target, token: string, chatId: string) {
  const path = chatsPath + chatId;
  if (!chatDetail.test(path)) return false;
  try {
    const response = await fetchTarget(target, path, {
      headers: { "X-Deployment-Id": target.id, Authorization: "Bearer " + token },
    });
    if (response.status !== 410 && response.status !== 404) return false;
    const body = await response.json();
    return body?.error === (response.status === 410 ? "expired" : "unknown");
  } catch {
    return false;
  }
}

export async function clearDeployment(target: Target) {
  await navigator.locks.request(key(target), async () => {
    await navigator.locks.request("cv/" + scope(target), () => clearOriginals(scope(target)));
    const session = await chrome.storage.session.get(null);
    const prefix = key(target) + "/conversation/";
    const drafts = Object.keys(session).filter(name => name.startsWith(prefix) ||
      pastedFor(name, target));
    await chrome.storage.session.remove(drafts);
    await navigator.locks.request(selected, async () => {
      const active = await savedTarget();
      const remove = [key(target), modelKey(target), "last-chat/" + scope(target)];
      if (active && key(active) === key(target)) remove.push(selected);
      await storage.remove(remove);
    });
  });
}

export async function deleteApplicant(target: Target, token: string) {
  await verify(target);
  const result = await request(target, applicantPath, {
    method: "DELETE", headers: {
      "Content-Type": "application/json", "X-Deployment-Id": target.id, Authorization: "Bearer " + token,
    },
    body: JSON.stringify({ confirm: true, deploymentId: target.id }),
  });
  if (!result || !("deleted" in result) || result.deleted !== true ||
      !("deploymentId" in result) || result.deploymentId !== target.id) {
    throw new ConnectionError("Удаление не подтверждено. Проверьте подключение.");
  }
  await clearDeployment(target);
}

export async function verify(target: Target) {
  await restrictStorage();
  const health: unknown = await request(target, healthPath, { headers: { "X-Deployment-Id": target.id } });
  if (!isHealth(health) || health.mode !== (target.owner ? "aws" : "local") || health.owner !== target.owner) {
    reportExtensionError("panel.deployment");
    throw new ConnectionError("Несовместимый сервер. Проверьте режим, владельца и версию.");
  }
  if (health.deploymentId !== target.id) {
    reportExtensionError("panel.deployment");
    throw new ConnectionError("Идентификатор сервера не совпадает. Проверьте данные в терминале.");
  }
  if (health.deleted) throw new DeletedDeployment("Данные удалены.");
  return health;
}

export async function pair(target: Target, code: string) {
  // Keep redemption and storage in the same order across panels in this Chrome profile.
  await navigator.locks.request(key(target), async () => {
    const result = await request(target, pairPath, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Deployment-Id": target.id },
      body: JSON.stringify({ code }),
    });
    if (!result) throw new ConnectionError("Код недействителен. Получите новый код в терминале.");
    if (!("token" in result) || !isCredential(result.token)) throw new Error("Invalid pairing response");
    await storage.set({ [key(target)]: result.token });
  });
}

export interface Draft {
  settings: Preferences;
  token: string;
}

export interface DeviceModel extends Selection {
  limits?: Limits;
  apiKey: string;
}

export const modelKey = (target: Target) => key(target) + "/model";

export async function savedModel(target: Target): Promise<DeviceModel | undefined> {
  const saved = (await storage.get(modelKey(target)))[modelKey(target)] as DeviceModel | undefined;
  if (saved === undefined) return;
  if (!isSelection({ provider: saved?.provider, model: saved?.model }) || !isProviderKey(saved.apiKey) ||
      (saved.limits !== undefined && !isLimits(saved.limits))) {
    throw new ConnectionError("Проверьте настройки модели.");
  }
  return saved;
}

export async function withDevice<T>(target: Target, action: () => Promise<T>) {
  return navigator.locks.request(key(target), async () => {
    if (!isCredential((await storage.get(key(target)))[key(target)])) throw new ConnectionError("Подключите устройство заново.");
    return action();
  });
}

export async function saveModel(target: Target, value: DeviceModel) {
  await withDevice(target, () => storage.set({ [modelKey(target)]: value }));
}

export async function providerRequest(target: Target, token: string, provider: Provider, action: "check" | "approve" | "models", apiKey?: string) {
  await verify(target);
  const result = await request(target, providerPath(provider, action === "models" ? "models" : "consent"), {
    method: action === "check" ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json", "X-Deployment-Id": target.id, Authorization: "Bearer " + token,
      ...(action === "models" && apiKey && { "X-Provider-Key": apiKey }),
    },
    body: action === "approve" ? JSON.stringify({ approved: true }) : undefined,
  });
  if (!result) throw new ConnectionError("Доступ отклонён. Проверьте подключение.");
  if (action === "models" && "models" in result && Array.isArray(result.models)) {
    return { models: result.models as Model[] };
  }
  if (action !== "models" && "approved" in result && typeof result.approved === "boolean") {
    return { approved: result.approved };
  }
  throw new Error("Invalid provider response");
}

export async function preferences(target: Target, draft?: Draft) {
  // A draft must use the credential that authorized its original read.
  const token = draft ? draft.token : (await storage.get(key(target)))[key(target)];
  if (!isCredential(token)) return undefined;
  const result = await request(target, applicantPath, {
    method: draft ? "PATCH" : "GET",
    headers: {
      "Content-Type": "application/json", "X-Deployment-Id": target.id, Authorization: "Bearer " + token,
    },
    body: draft && JSON.stringify(draft.settings),
  });
  if (result === null) return null;
  if (!isPreferences(result)) throw new Error("Invalid preferences response");
  return { token, settings: result };
}
