import { Navigation } from "./navigation.tsx";
import { ModelSettings } from "./model.tsx";
import { ProfileSection } from "./profile.tsx";
import type { Profile } from "@helper/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { endpoint, isDeploymentId } from "@helper/contracts";
import { clearDeployment, ConnectionError, DeletedDeployment, deleteApplicant, key, pair, preferences, savedTarget, verify, type Draft, type DeviceModel } from "./connection.ts";

function Panel() {
  const [id, setId] = useState("");
  const [status, setStatus] = useState("");
  const [checking, setChecking] = useState(true);
  const [verified, setVerified] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [code, setCode] = useState("");
  const [model, setModel] = useState<DeviceModel>();
  const [profile, setProfile] = useState<Profile>();
  const [confirming, setConfirming] = useState(false);
  const connection = useRef(0);

  function cleared() {
    connection.current++;
    setChecking(false);
    setId("");
    setCode("");
    setVerified(false);
    setDraft(undefined);
    setModel(undefined);
    setProfile(undefined);
    setConfirming(false);
    setStatus("Данные удалены.");
  }

  async function confirmLocalDeletion(target: string) {
    try {
      await clearDeployment(target);
      cleared();
    } catch {
      setStatus("Не удалось очистить данные устройства. Проверьте подключение ещё раз.");
    }
  }

  async function erase() {
    if (!draft || checking) return;
    setChecking(true);
    try {
      await deleteApplicant(id.trim(), draft.token);
      cleared();
    } catch (error) {
      if (error instanceof DeletedDeployment) await confirmLocalDeletion(id.trim());
      else setStatus("Удаление не подтверждено. Проверьте подключение.");
    } finally {
      setChecking(false);
    }
  }

  function connected(result: Draft | null | undefined, saved: boolean) {
    setDraft(result ?? undefined);
    if (result === null) setStatus("Доступ отклонён. Подключите устройство заново.");
    else setStatus(saved ? "Сохранено" : "Подключено");
  }

  async function connect(target: string, action: "check" | "pair" | "save") {
    const attempt = ++connection.current;
    setChecking(true);
    setConfirming(false);
    setModel(undefined);
    setProfile(undefined);
    setStatus("Проверяем подключение…");
    setVerified(false);
    try {
      await verify(target);
      if (connection.current !== attempt) return;
      setVerified(true);
      if (action === "pair") {
        setCode("");
        await pair(target, code.trim());
        if (connection.current !== attempt) return;
      }
      const result = await preferences(target, action === "save" ? draft : undefined);
      if (connection.current !== attempt) return;
      connected(result, action === "save");
    } catch (error) {
      if (connection.current !== attempt) return;
      if (error instanceof DeletedDeployment) return await confirmLocalDeletion(target);
      setStatus(error instanceof ConnectionError ? error.message :
        "Сервер недоступен. Проверьте запуск и доверие к сертификату.");
    } finally {
      if (connection.current === attempt) setChecking(false);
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

  useEffect(() => {
    if (!id) return;
    function changed(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      const credential = changes[key(id.trim())];
      if (area === "local" && credential && credential.newValue === undefined) {
        cleared();
        setStatus("Подключите устройство заново.");
      }
    }
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, [id]);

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
          setDraft(undefined);
          setModel(undefined);
          setProfile(undefined);
          setCode("");
          setConfirming(false);
        }} />
      <button type="submit" disabled={checking}>Проверить подключение</button>
    </form>
    {verified && !draft && <form onSubmit={event => {
      event.preventDefault();
      void connect(id.trim(), "pair");
    }}>
      <label htmlFor="code">Код сопряжения</label>
      <input id="code" type="password" autoComplete="off" disabled={checking} required
        value={code} onChange={event => setCode(event.target.value)} />
      <button type="submit" disabled={checking}>Подключить устройство</button>
    </form>}
    {draft && <form onSubmit={event => {
      event.preventDefault();
      void connect(id.trim(), "save");
    }}>
      <label htmlFor="instructions">Личные инструкции</label>
      <textarea id="instructions" rows={4} maxLength={4000} disabled={checking}
        value={draft.settings.instructions} onChange={event => {
          setDraft({ ...draft, settings: { ...draft.settings, instructions: event.target.value } });
          setStatus("");
        }} />
      <button type="submit" disabled={checking}>Сохранить</button>
    </form>}
    <output>{status}</output>
    {verified && draft && <>
      <ModelSettings key={id} id={id.trim()} token={draft.token} onSelection={setModel} />
      <ProfileSection key={id} id={id.trim()} token={draft.token} model={model} onLoad={setProfile} />
      {model && !profile?.version && <p>Одобрите профиль опыта, чтобы начать интервью.</p>}
      <Navigation key={id} id={id.trim()} token={draft.token} ready={!model || !!profile?.version} simulated={!model} />
      {confirming ? <section>
        <p>Удалить CV, профиль опыта, инструкции, согласия и все чаты из этого развёртывания? Все устройства потеряют доступ. На этом устройстве будут удалены локальные копии и ключи. Другие устройства очистят копии после подтверждения при подключении.</p>
        <p>Сохранятся скачанные файлы экспорта, данные у провайдеров, другие развёртывания и ресурсы AWS.</p>
        <button type="button" disabled={checking} onClick={() => void erase()}>Подтвердить удаление</button>
        <button type="button" disabled={checking} onClick={() => setConfirming(false)}>Отмена</button>
      </section> : <button type="button" onClick={() => setConfirming(true)}>Удалить мои данные</button>}
    </>}
    <aside>Проверка бесплатна. Запросы к ИИ оплачиваются отдельно по тарифу провайдера.</aside>
  </>;
}

createRoot(document.querySelector("main")!).render(<Panel />);
