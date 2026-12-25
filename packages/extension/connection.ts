import {
  applicantPath, endpoint, healthPath, isCredential, isDeploymentId, isLocalHealth,
  isPreferences, pairPath, type Preferences,
} from "@helper/contracts";

const storage = chrome.storage.local;
const key = (id: string) => endpoint + "/" + id;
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

async function request(path: string, options: RequestInit = {}) {
  const response = await fetch(endpoint + path, {
    ...options, credentials: "omit", redirect: "error", cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
  if (response.status === 401 && path !== healthPath) return null;
  if (response.status === 409) throw new ConnectionError("Настройки изменились на другом устройстве. Проверьте подключение, чтобы загрузить новую версию.");
  if (!response.ok) throw new Error(`Request failed with HTTP ${response.status}`);
  const body: unknown = await response.json();
  if (!body || typeof body !== "object") throw new Error("Expected a JSON object");
  return body;
}

export async function verify(id: string) {
  await restrictStorage();
  const health: unknown = await request(healthPath);
  if (!isLocalHealth(health)) throw new ConnectionError("Несовместимый сервер. Проверьте режим и версию.");
  if (health.deploymentId !== id) throw new ConnectionError("Идентификатор сервера не совпадает. Проверьте данные в терминале.");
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
    await storage.set({ [key(id)]: result.token, [selected]: id });
  });
}

export interface Draft {
  settings: Preferences;
  token: string;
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
