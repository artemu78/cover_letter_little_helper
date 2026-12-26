import { Navigation } from "./navigation.tsx";
import { monitorErrors } from "./diagnostics.ts";
import { ModelSettings } from "./model.tsx";
import { ProfileSection } from "./profile.tsx";
import type { Profile } from "@helper/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { createRoot } from "react-dom/client";
import { endpoint, isDeploymentId, isOwner, isAwsEndpoint } from "@helper/contracts";
import { warningTitle, warningText } from "../contracts/aws-warning.ts";
import { type Target, selectTarget, clearDeployment, ConnectionError, DeletedDeployment, deleteApplicant, key, pair, preferences, savedTarget, verify, type Draft, type DeviceModel } from "./connection.ts";

function field(values: FormData, name: string) {
  const value = values.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function CloudSetup({ activate, forget, cancel, busy }: Readonly<{
  activate: (target: Target) => void; forget: (target: Target) => void; cancel: () => void; busy: boolean;
}>) {
  const [candidate, setCandidate] = useState<Target>();
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState("");
  return <section>
    {candidate ? <>
      <p>Аккаунт владельца AWS {candidate.owner}</p>
      <code>{candidate.origin}</code>
      <code>{candidate.id}</code>
      {removing ? <>
        <p>Удалить с этого устройства оригиналы CV, черновики, ключи провайдера и токен этого развёртывания?
          Данные на сервере и ресурсы AWS сохранятся. Для отзыва устройства используйте команду владельца.</p>
        <button type="button" disabled={busy} onClick={() => forget(candidate)}>Подтвердить очистку устройства</button>
      </> : <>
        <p><strong>{warningTitle}</strong> {warningText}</p>
        <button type="button" disabled={busy} onClick={() => activate(candidate)}>Понимаю, подключиться к AWS</button>
        <button type="button" disabled={busy} onClick={() => setRemoving(true)}>Удалить только с этого устройства</button>
      </>}
    </> : <form onSubmit={event => {
      event.preventDefault();
      const values = new FormData(event.currentTarget);
      const owner = field(values, "owner");
      const origin = field(values, "origin").replace(/\/$/, "");
      const id = field(values, "id");
      if (!isOwner(owner) || !isAwsEndpoint(origin) || !isDeploymentId(id)) {
        setError("Скопируйте номер аккаунта, HTTPS-адрес Lambda и идентификатор из команды сопряжения.");
        return;
      }
      setCandidate({ owner, origin, id });
    }}>
      <label>Аккаунт владельца AWS<input name="owner" required autoComplete="off" /></label>
      <label>Адрес сервера AWS<input name="origin" required autoComplete="off" /></label>
      <label>Идентификатор AWS<input name="id" required autoComplete="off" /></label>
      <button type="submit">Продолжить</button>
      {error && <output>{error}</output>}
    </form>}
    <button type="button" disabled={busy} onClick={cancel}>Отмена</button>
  </section>;
}

const localNotice = "Требуется запущенный локальный сервер. Эмуляция не использует облачные ресурсы AWS. Запросы к ИИ могут быть платными.";

function Workspace({ target, token }: Readonly<{ target: Target; token: string }>) {
  const [model, setModel] = useState<DeviceModel>();
  const [profile, setProfile] = useState<Profile>();
  return <>
    <ModelSettings target={target} token={token} onSelection={setModel} />
    <ProfileSection target={target} token={token} model={model} onLoad={setProfile} />
    {model && !profile?.version && <p>Одобрите профиль опыта, чтобы начать интервью.</p>}
    <Navigation target={target} token={token} ready={!model || !!profile?.version} simulated={!model} />
  </>;
}

async function verifyConnection(target: Target, switching: boolean) {
  if (switching && target.owner) {
    const granted = await chrome.permissions.request({ origins: [target.origin + "/*"] });
    if (!granted) throw new ConnectionError("Разрешите доступ к адресу сервера AWS в Chrome.");
  }
  await verify(target);
}

function Panel() {
  const [active, setActive] = useState<Target>();
  const [setup, setSetup] = useState<"local" | "aws">();
  const [id, setId] = useState("");
  const [status, setStatus] = useState("");
  const [checking, setChecking] = useState(true);
  const [verified, setVerified] = useState(false);
  const [draft, setDraft] = useState<Draft>();
  const [code, setCode] = useState("");
  const [confirming, setConfirming] = useState(false);
  const connection = useRef(0);

  function reset(target?: Target) {
    setId(target?.id ?? "");
    setActive(target);
    setCode("");
    setVerified(false);
    setDraft(undefined);
    setConfirming(false);
    setSetup(undefined);
  }

  function cleared() {
    connection.current++;
    setChecking(false);
    reset();
    setStatus("Данные удалены.");
  }

  async function clearDevice(target: Target, offline = false) {
    setChecking(true);
    try {
      await clearDeployment(target);
      if (active && key(active) === key(target)) cleared();
      setSetup(undefined);
      setStatus(offline ? "Данные удалены с этого устройства." : "Данные удалены.");
    } catch {
      setStatus("Не удалось очистить данные устройства. Повторите попытку.");
    } finally {
      setChecking(false);
    }
  }

  async function erase() {
    if (!active || !draft || checking) return;
    setChecking(true);
    try {
      await deleteApplicant(active, draft.token);
      cleared();
    } catch (error) {
      if (error instanceof DeletedDeployment) await clearDevice(active);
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

  async function connect(target: Target, action: "check" | "pair" | "save" | "switch") {
    const attempt = ++connection.current;
    setChecking(true);
    setStatus("Проверяем подключение…");
    if (action !== "switch") setVerified(false);
    try {
      await verifyConnection(target, action === "switch");
      if (connection.current !== attempt) return;
      if (action === "switch") {
        await selectTarget(target);
        if (connection.current !== attempt) return;
        reset(target);
      }
      if (action === "pair") {
        setVerified(true);
        setCode("");
        await pair(target, code.trim());
        if (connection.current !== attempt) return;
      }
      const result = await preferences(target, action === "save" ? draft : undefined);
      if (connection.current !== attempt) return;
      setVerified(true);
      connected(result, action === "save");
    } catch (error) {
      if (connection.current !== attempt) return;
      if (error instanceof DeletedDeployment) return await clearDevice(target);

      setStatus(error instanceof ConnectionError ? error.message :
        "Сервер недоступен. Проверьте запуск и доверие к сертификату.");
    } finally {
      if (connection.current === attempt) setChecking(false);
    }
  }

  useEffect(() => {
    void savedTarget().then(target => {
      if (target) {
        setActive(target);
        setId(target.id);
        return connect(target, "check");
      }
      setChecking(false);
    }).catch(() => {
      setChecking(false);
      setStatus("Не удалось открыть хранилище расширения.");
    });
  }, []);

  useEffect(() => {
    if (!active) return;
    const credentialKey = key(active);
    function changed(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      const credential = changes[credentialKey];
      if (area === "local" && credential && credential.newValue === undefined) {
        cleared();
        setStatus("Подключите устройство заново.");
      }
    }
    chrome.storage.onChanged.addListener(changed);
    return () => chrome.storage.onChanged.removeListener(changed);
  }, [active]);

  function check(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (active?.owner && !setup) {
      void connect(active, "check");
      return;
    }
    const entered = field(new FormData(event.currentTarget), "deployment");
    if (!isDeploymentId(entered)) {
      setStatus("Скопируйте идентификатор из терминала, где запущен сервер.");
      return;
    }
    if (!setup && active?.id === entered) void connect(active, "check");
    else void connect({ origin: endpoint, id: entered }, "switch");
  }

  function cancelSetup() {
    setSetup(undefined);
    setStatus("");
  }

  return <>
    {active?.owner ? <>
      <h1>Реальный AWS</h1>
      <p>Аккаунт владельца AWS {active.owner}</p>
    </> : <>
      <h1>Локальная эмуляция AWS</h1>
      <p>Рекомендуем для начала. Аккаунт AWS не нужен.</p>
      <p>Во время работы держите запущенными Docker и локальный сервер SAM.</p>
      <p>{localNotice}</p>
    </>}
    <code>{active?.origin ?? endpoint}</code>
    {!setup && <button type="button" disabled={checking} onClick={() => setSetup("aws")}>
      {active?.owner ? "Изменить подключение AWS" : "Реальный AWS"}
    </button>}
    {active?.owner && !setup && <button type="button" disabled={checking} onClick={() => setSetup("local")}>
      Локальная эмуляция AWS
    </button>}
    {setup === "aws" && <CloudSetup busy={checking} cancel={cancelSetup} forget={target => void clearDevice(target, true)}
      activate={target => void connect(target, "switch")} />}
    {setup === "local" && <section>
      <p>{localNotice}</p>
      <code>{endpoint}</code>
      <form onSubmit={check}>
        <label htmlFor="local-id">Идентификатор развёртывания</label>
        <input id="local-id" name="deployment" disabled={checking} autoComplete="off" required />
        <button type="submit" disabled={checking}>Проверить подключение</button>
        <button type="button" disabled={checking} onClick={cancelSetup}>Отмена</button>
      </form>
    </section>}
    <div hidden={!!setup}>
      {!setup && <form onSubmit={check}>
        <label htmlFor="deployment">Идентификатор развёртывания</label>
        <input id="deployment" name="deployment" value={id} disabled={checking || !!active?.owner} autoComplete="off"
          placeholder="Скопируйте из терминала" onChange={event => {
            if (active) cleared();
            setId(event.target.value);
            setStatus("");
          }} />
        <button type="submit" disabled={checking}>Проверить подключение</button>
      </form>}
      {active && verified && !draft && <form onSubmit={event => {
        event.preventDefault();
        void connect(active, "pair");
      }}>
        <label htmlFor="code">Код сопряжения</label>
        <input id="code" type="password" autoComplete="off" disabled={checking} required
          value={code} onChange={event => setCode(event.target.value)} />
        <button type="submit" disabled={checking}>Подключить устройство</button>
      </form>}
      {active && draft && <form onSubmit={event => {
        event.preventDefault();
        void connect(active, "save");
      }}>
        <label htmlFor="instructions">Личные инструкции</label>
        <textarea id="instructions" rows={4} maxLength={4000} disabled={checking}
          value={draft.settings.instructions} onChange={event => {
            setDraft({ ...draft, settings: { ...draft.settings, instructions: event.target.value } });
            setStatus("");
          }} />
        <button type="submit" disabled={checking}>Сохранить</button>
      </form>}

      {active && verified && draft && <>
        <Workspace key={key(active)} target={active} token={draft.token} />
        {confirming ? <section>
          <p>Удалить CV, профиль опыта, инструкции, согласия и все чаты из этого развёртывания? Все устройства потеряют доступ. На этом устройстве будут удалены локальные копии и ключи. Другие устройства очистят копии после подтверждения при подключении.</p>
          <p>Сохранятся скачанные файлы экспорта, данные у провайдеров, другие развёртывания и ресурсы AWS.</p>
          <button type="button" disabled={checking} onClick={() => void erase()}>Подтвердить удаление</button>
          <button type="button" disabled={checking} onClick={() => setConfirming(false)}>Отмена</button>
        </section> : <button type="button" onClick={() => setConfirming(true)}>Удалить мои данные</button>}
      </>}
    </div>
    <output>{status}</output>
    <aside>{active?.owner ? "Использование AWS может повлечь расходы." : "Проверка бесплатна."} Запросы к ИИ оплачиваются отдельно по тарифу провайдера.</aside>
  </>;
}

monitorErrors("panel");
createRoot(document.querySelector("main")!).render(<Panel />);
