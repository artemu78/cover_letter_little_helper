import { useEffect, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { endpoint, isDeploymentId, type Preferences } from "@helper/contracts";
import { ConnectionError, pair, preferences, savedTarget, verify } from "./connection.ts";

function Panel() {
  const [id, setId] = useState("");
  const [status, setStatus] = useState("");
  const [checking, setChecking] = useState(true);
  const [verified, setVerified] = useState(false);
  const [settings, setSettings] = useState<Preferences>();
  const [code, setCode] = useState("");

  async function connect(target: string, action: "check" | "pair" | "save") {
    setChecking(true);
    setStatus("Проверяем подключение…");
    if (action === "check") setSettings(undefined);
    setVerified(false);
    try {
      await verify(target);
      setVerified(true);
      if (action === "pair") {
        setCode("");
        await pair(target, code.trim());
      }
      const result = await preferences(target, action === "save" ? settings : undefined);
      setSettings(result ?? undefined);
      if (result === null) setStatus("Доступ отклонён. Подключите устройство заново.");
      else setStatus(action === "save" ? "Сохранено" : "Подключено");
    } catch (error) {
      setStatus(error instanceof ConnectionError ? error.message :
        "Сервер недоступен. Проверьте запуск и доверие к сертификату.");
    } finally {
      setChecking(false);
    }
  }

  useEffect(() => {
    void savedTarget().then(target => {
      setId(target);
      if (target) return connect(target, "check");
      setChecking(false);
    }).catch(() => {
      setChecking(false);
      setStatus("Не удалось открыть хранилище расширения.");
    });
  }, []);

  function check(event: FormEvent) {
    event.preventDefault();
    if (!isDeploymentId(id.trim())) {
      setStatus("Скопируйте идентификатор из терминала, где запущен сервер.");
      return;
    }
    void connect(id.trim(), "check");
  }

  return <>
    <h1>Локальная эмуляция AWS</h1>
    <p>Рекомендуем для начала. Аккаунт AWS не нужен.</p>
    <p>Во время работы держите запущенными Docker и локальный сервер SAM.</p>
    <code>{endpoint}</code>
    <form onSubmit={check}>
      <label htmlFor="deployment">Идентификатор развёртывания</label>
      <input id="deployment" value={id} disabled={checking} autoComplete="off"
        placeholder="Скопируйте из терминала" onChange={event => {
          setId(event.target.value);
          setStatus("");
          setVerified(false);
          setSettings(undefined);
          setCode("");
        }} />
      <button type="submit" disabled={checking}>Проверить подключение</button>
    </form>
    {verified && !settings && <form onSubmit={event => {
      event.preventDefault();
      void connect(id.trim(), "pair");
    }}>
      <label htmlFor="code">Код сопряжения</label>
      <input id="code" type="password" autoComplete="off" disabled={checking} required
        value={code} onChange={event => setCode(event.target.value)} />
      <button disabled={checking}>Подключить устройство</button>
    </form>}
    {settings && <form onSubmit={event => {
      event.preventDefault();
      void connect(id.trim(), "save");
    }}>
      <label htmlFor="instructions">Личные инструкции</label>
      <textarea id="instructions" rows={4} maxLength={4000} disabled={checking}
        value={settings.instructions} onChange={event => {
          setSettings({ ...settings, instructions: event.target.value });
          setStatus("");
        }} />
      <button disabled={checking}>Сохранить</button>
    </form>}
    <output>{status}</output>
    <aside>Проверка бесплатна. Запросы к ИИ оплачиваются отдельно по тарифу провайдера.</aside>
  </>;
}

createRoot(document.querySelector("main")!).render(<Panel />);
