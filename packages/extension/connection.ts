import {
  applicantPath, endpoint, healthPath, isCredential, isDeploymentId, isLocalHealth,
  isPreferences, pairPath, type Preferences, type Selection, type Limits, type Model, type Provider, providerPath,
  isProviderKey, isLimits, isSelection, profilePath, previewPath, approvePath, chatsPath, chatDetail,
} from "@helper/contracts";

import { clearOriginals } from "./cv-store.ts";

const storage = chrome.storage.local;
export const key = (id: string) => endpoint + "/" + id;
const selected = endpoint + "/selected";
export class ConnectionError extends Error {}

async function restrictStorage() {
  try {
    await storage.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
  } catch {
    throw new ConnectionError("Не удалось открыть хранилище расширения.");
  }
}

export async function savedTarget() {
  await restrictStorage();
  const id = (await storage.get(selected))[selected];
  return isDeploymentId(id) ? id : "";
}

function fetchLocal(path: string, options: RequestInit = {}) {
  return fetch(endpoint + path, {
    ...options, credentials: "omit", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
}

async function request(path: string, options: RequestInit = {}) {
  const response = await fetchLocal(path, options);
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
  const body: unknown = await response.json();
  if (!body || typeof body !== "object") throw new Error("Expected a JSON object");
  return body;
}

export async function profileRequest<T>(id: string, token: string, path: string, body?: unknown, apiKey?: string) {
  await verify(id);
  const writeMethod = path === profilePath ? "PATCH" : "POST";
  const result = await request(path, {
    method: body === undefined ? "GET" : writeMethod,
    headers: {
      "Content-Type": "application/json", "X-Deployment-Id": id, Authorization: "Bearer " + token,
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
export async function confirmedExpired(id: string, token: string, chatId: string) {
  const path = chatsPath + chatId;
  if (!chatDetail.test(path)) return false;
  try {
    const response = await fetchLocal(path, {
      headers: { "X-Deployment-Id": id, Authorization: "Bearer " + token },
    });
    if (response.status !== 410 && response.status !== 404) return false;
    const body = await response.json();
    return body?.error === (response.status === 410 ? "expired" : "unknown");
  } catch {
    return false;
  }
}

export async function clearDeployment(id: string) {
  await navigator.locks.request(key(id), async () => {
    await navigator.locks.request("cv/" + id, () => clearOriginals(id));
    const session = await chrome.storage.session.get(null);
    const prefix = key(id) + "/conversation/";
    const drafts = Object.keys(session).filter(name => name.startsWith(prefix) ||
      (name.startsWith("pasted/") && name.endsWith("/" + id)));
    await chrome.storage.session.remove(drafts);
    await navigator.locks.request(selected, async () => {
      const local = await storage.get(selected);
      const remove = [key(id), modelKey(id), "last-chat/" + id];
      if (local[selected] === id) remove.push(selected);
      await storage.remove(remove);
    });
  });
}

export async function deleteApplicant(id: string, token: string) {
  await verify(id);
  const result = await request(applicantPath, {
    method: "DELETE", headers: {
      "Content-Type": "application/json", "X-Deployment-Id": id, Authorization: "Bearer " + token,
    },
    body: JSON.stringify({ confirm: true, deploymentId: id }),
  });
  if (!result || !("deleted" in result) || result.deleted !== true ||
      !("deploymentId" in result) || result.deploymentId !== id) {
    throw new ConnectionError("Удаление не подтверждено. Проверьте подключение.");
  }
  await clearDeployment(id);
}

export async function verify(id: string) {
  await restrictStorage();
  const health: unknown = await request(healthPath, { headers: { "X-Deployment-Id": id } });
  if (!isLocalHealth(health)) throw new ConnectionError("Несовместимый сервер. Проверьте режим и версию.");
  if (health.deploymentId !== id) throw new ConnectionError("Идентификатор сервера не совпадает. Проверьте данные в терминале.");
  if (health.deleted) throw new DeletedDeployment("Данные удалены.");
  return health;
}

export async function pair(id: string, code: string) {
  // Keep redemption and storage in the same order across panels in this Chrome profile.
  await navigator.locks.request(key(id), async () => {
    const result = await request(pairPath, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Deployment-Id": id },
      body: JSON.stringify({ code }),
    });
    if (!result) throw new ConnectionError("Код недействителен. Получите новый код в терминале.");
    if (!("token" in result) || !isCredential(result.token)) throw new Error("Invalid pairing response");
    await navigator.locks.request(selected, () => storage.set({ [key(id)]: result.token, [selected]: id }));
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

export const modelKey = (id: string) => key(id) + "/model";

export async function savedModel(id: string): Promise<DeviceModel | undefined> {
  const saved = (await storage.get(modelKey(id)))[modelKey(id)] as DeviceModel | undefined;
  if (saved === undefined) return;
  if (!isSelection({ provider: saved?.provider, model: saved?.model }) || !isProviderKey(saved.apiKey) ||
      (saved.limits !== undefined && !isLimits(saved.limits))) {
    throw new ConnectionError("Проверьте настройки модели.");
  }
  return saved;
}

export async function withDevice<T>(id: string, action: () => Promise<T>) {
  return navigator.locks.request(key(id), async () => {
    if (!isCredential((await storage.get(key(id)))[key(id)])) throw new ConnectionError("Подключите устройство заново.");
    return action();
  });
}

export async function saveModel(id: string, value: DeviceModel) {
  await withDevice(id, () => storage.set({ [modelKey(id)]: value }));
}

export async function providerRequest(id: string, token: string, provider: Provider, action: "check" | "approve" | "models", apiKey?: string) {
  await verify(id);
  const result = await request(providerPath(provider, action === "models" ? "models" : "consent"), {
    method: action === "check" ? "GET" : "POST",
    headers: {
      "Content-Type": "application/json", "X-Deployment-Id": id, Authorization: "Bearer " + token,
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

export async function preferences(id: string, draft?: Draft) {
  // A draft must use the credential that authorized its original read.
  const token = draft ? draft.token : (await storage.get(key(id)))[key(id)];
  if (!isCredential(token)) return undefined;
  const result = await request(applicantPath, {
    method: draft ? "PATCH" : "GET",
    headers: {
      "Content-Type": "application/json", "X-Deployment-Id": id, Authorization: "Bearer " + token,
    },
    body: draft && JSON.stringify(draft.settings),
  });
  if (result === null) return null;
  if (!isPreferences(result)) throw new Error("Invalid preferences response");
  return { token, settings: result };
}
