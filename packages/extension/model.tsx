import { useEffect, useState } from "react";
import { providers, isProvider, isProviderKey, isSelection, type Model, type Provider } from "@helper/contracts";
import { type Target, ConnectionError, modelKey, providerRequest, savedModel, saveModel, type DeviceModel } from "./connection.ts";

function limits(model: Model) {
  return [
    model.contextWindow && "контекст " + model.contextWindow,
    model.inputLimit && "вход " + model.inputLimit,
    model.outputLimit && "выход " + model.outputLimit,
  ].filter(Boolean).join(" · ");
}

export function ModelSettings({ target, token, onSelection }: Readonly<{
  target: Target; token: string; onSelection: (model?: DeviceModel) => void;
}>) {
  const [active, setActive] = useState<DeviceModel>();
  const [provider, setProvider] = useState<Provider | "">("");
  const [model, setModel] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [models, setModels] = useState<Model[]>([]);
  const [busy, setBusy] = useState(true);
  const [consent, setConsent] = useState(false);
  const [status, setStatus] = useState("");

  useEffect(() => {
    function restore() {
      void savedModel(target).then(saved => {
        setActive(saved);
        onSelection(saved);
        setProvider(saved?.provider ?? "");
        setModel(saved?.model ?? "");
        setApiKey(saved?.apiKey ?? "");
        setConsent(false);
        setModels([]);
      }).catch(() => setStatus("Не удалось загрузить настройки модели.")).finally(() => setBusy(false));
    }
    function changed(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if (area === "local" && modelKey(target) in changes) restore();
    }
    restore();
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, [target]);

  async function load() {
    if (!provider || !isProviderKey(apiKey)) return;
    setBusy(true);
    setModels([]);
    setStatus("");
    try {
      const result = await providerRequest(target, token, provider, "models", apiKey);
      setModels(result.models ?? []);
      if (!result.models?.length) setStatus("Введите модель вручную.");
    } catch (error) {
      setStatus(error instanceof ConnectionError ? error.message : "Каталог недоступен. Введите модель вручную.");
    } finally {
      setBusy(false);
    }
  }

  async function save(approve: boolean) {
    const selection = { provider, model: model.trim() };
    if (!isSelection(selection) || !isProviderKey(apiKey) || selection.model.includes(apiKey)) {
      setStatus("Проверьте идентификатор модели и API-ключ.");
      return;
    }
    setBusy(true);
    setStatus("");
    try {
      const result = await providerRequest(target, token, selection.provider, approve ? "approve" : "check");
      if (!result.approved) {
        setConsent(true);
        return;
      }
      const sameModel = active?.provider === selection.provider && active.model === selection.model;
      let limits = sameModel ? active.limits : undefined;
      const entry = models.find(item => item.id === selection.model);
      if (entry) {
        const { contextWindow, inputLimit, outputLimit } = entry;
        limits = { contextWindow, inputLimit, outputLimit };
      }
      const saved = { ...selection, apiKey, limits };
      await saveModel(target, saved);
      setActive(saved);
      onSelection(saved);
      setConsent(false);
    } catch (error) {
      setStatus(error instanceof ConnectionError ? error.message : "Не удалось сохранить модель.");
    } finally {
      setBusy(false);
    }
  }

  const selected = models.find(item => item.id === model);
  return <section>
    <h2>ИИ на этом устройстве</h2>
    <p>{active ? <>{providers[active.provider]} · <span>Выбрана модель {active.model}</span></> : "Симулятор"}</p>
    <form onSubmit={event => {
      event.preventDefault();
      void save(false);
    }}>
      <label htmlFor="provider">Провайдер</label>
      <select id="provider" value={provider} disabled={busy || consent} onChange={event => {
        const value = event.target.value;
        setProvider(isProvider(value) ? value : "");
        setApiKey(active?.provider === value ? active.apiKey : "");
        setModel(active?.provider === value ? active.model : "");
        setModels([]);
        setStatus("");
      }}>
        <option value="" disabled>Выберите провайдера</option>
        {Object.entries(providers).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      {provider && <>
        <label htmlFor="api-key">API-ключ</label>
        <input id="api-key" type="password" autoComplete="off" required maxLength={2048}
          disabled={busy || consent} value={apiKey} onChange={event => {
            setApiKey(event.target.value.trim());
            setModels([]);
            setStatus("");
          }} />
        <button type="button" disabled={busy || consent || !isProviderKey(apiKey)} onClick={() => void load()}>
          Загрузить модели
        </button>
        <label htmlFor="model">Модель</label>
        <input id="model" list="models" autoComplete="off" placeholder="Идентификатор модели" required
          maxLength={256} disabled={busy || consent} value={model} onChange={event => setModel(event.target.value)} />
        <datalist id="models">
          {models.map(item => <option key={item.id} value={item.id}>{limits(item)}</option>)}
        </datalist>
        {selected && <small>{limits(selected)}</small>}
        <button type="submit" disabled={busy || consent}>Сохранить модель</button>
      </>}
      {consent && provider && <>
        <p>Разрешить передачу данных в {providers[provider]} для этого развёртывания? Запросы могут включать извлечённый текст CV, весь профиль опыта, включая факты Private, и текущий чат. Согласие действует на всех подключённых устройствах и при смене модели.</p>
        <button type="button" disabled={busy} onClick={() => void save(true)}>Разрешить</button>
        <button type="button" disabled={busy} onClick={() => setConsent(false)}>Отказаться</button>
      </>}
    </form>
    <output>{status}</output>
  </section>;
}
