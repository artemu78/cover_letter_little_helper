import { useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { endpoint, healthPath, isDeploymentId, isLocalHealth } from "@helper/contracts";

function Panel() {
  const [id, setId] = useState("");
  const [status, setStatus] = useState("");
  const [checking, setChecking] = useState(false);

  async function check(event: FormEvent) {
    event.preventDefault();
    const expected = id.trim();
    if (!isDeploymentId(expected)) {
      setStatus("Скопируйте идентификатор из терминала, где запущен сервер.");
      return;
    }
    setChecking(true);
    setStatus("Проверяем подключение…");
    try {
      const response = await fetch(endpoint + healthPath, {
        credentials: "omit",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw new Error(`Health check failed with HTTP ${response.status}`);
      const health: unknown = await response.json();
      if (!isLocalHealth(health)) {
        setStatus("Несовместимый сервер. Проверьте режим и версию.");
      } else if (health.deploymentId !== expected) {
        setStatus("Идентификатор сервера не совпадает. Проверьте данные в терминале.");
      } else {
        setStatus("Подключено");
      }
    } catch {
      setStatus("Сервер недоступен. Проверьте запуск и доверие к сертификату.");
    } finally {
      setChecking(false);
    }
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
        }} />
      <button type="submit" disabled={checking}>Проверить подключение</button>
    </form>
    <output>{status}</output>
    <aside>Проверка бесплатна. Запросы к ИИ оплачиваются отдельно по тарифу провайдера.</aside>
  </>;
}

createRoot(document.querySelector("main")!).render(<Panel />);
