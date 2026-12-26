import { useEffect, useRef, useState } from "react";
import {
  decisions, supportsSimulation, type Decision, generateNow, chatsPath, operationPath, languages, simulatorLanguages, type Language, type LanguageChoices,
  type Event, type Status, type Turn, type Chat, type ChatSummary, type LearningDecision, type Merge,
} from "@helper/contracts";
import { Letter } from "./letter.tsx";
import { type Target, key as deploymentKey, fetchTarget, savedModel, verify, withDevice } from "./connection.ts";
import { reportExtensionError } from "./diagnostics.ts";


const failures = {
  invalidKey: "Проверьте API-ключ провайдера.",
  provider: "Ошибка провайдера. Проверьте модель и доступ.",
  context: "Выберите модель с большим контекстом.",
  incomplete: "Провайдер не завершил ответ.",
};

function completionMessage(event: Event) {
  if (event.type === "done") return "Ответ сохранён";
  if (event.failure) return event.notice ?? failures[event.failure];
  return "Не удалось подтвердить завершение запроса.";
}

function declineLabel(linked?: boolean, conflict?: boolean) {
  if (linked) return "Закрыть уточнение";
  return conflict ? "Оставить прежний" : "Не сохранять";
}

interface Draft {
  text: string;
  operationId?: string;
  retry?: boolean;
}

export function Conversation({ target, token, chat, tab, onActivity, onExpired, simulated }: Readonly<{
  target: Target; token: string; chat: ChatSummary; tab: chrome.tabs.Tab;
  simulated: boolean;
  onActivity: (expires: number) => void; onExpired: () => void;
}>) {
  const chatId = chat.id;
  const server = target.owner ? "сервер AWS" : "локальный сервер";
  const updateRequired = "Обновите " + server + " для поддержки сопроводительных писем.";
  const key = deploymentKey(target) + "/conversation/" + tab.windowId + "/" + chatId;
  const [status, setStatus] = useState<Chat | Status>();
  const [edits, setEdits] = useState<Partial<LanguageChoices>>({});
  const [text, setText] = useState("");
  const [progress, setProgress] = useState("");
  const [notice, setNotice] = useState<string>();
  const [busy, setBusy] = useState(true);
  const running = useRef(false);
  const [failed, setFailed] = useState(false);
  const [partial, setPartial] = useState("");
  const mounted = useRef(false);
  const submitted = status && "turn" in status && status.active === status.turn.operationId
    ? status.turn.languages : undefined;
  const choices: LanguageChoices = { interview: "auto", letter: "auto", ...status?.languages, ...submitted, ...edits };
  const unsupported = simulated && !supportsSimulation(choices, !!status?.vacancy);
  const blocked = busy || unsupported;
  const decision = status?.decision?.kind;

  async function request(path: string, turn?: Turn | LearningDecision | { text: string; expectedRevision: number }, apiKey?: string) {
    let method = turn ? "POST" : "GET";
    if (path.endsWith("/letter")) method = "PATCH";
    const response = await fetchTarget(target, path, {
      method,
      headers: {
        "Content-Type": "application/json", "X-Deployment-Id": target.id, Authorization: "Bearer " + token,
        ...(apiKey && { "X-Provider-Key": apiKey }),
      },
      body: turn && JSON.stringify(turn),
      signal: AbortSignal.timeout(27000),
    });
    if (response.status === 410 || (response.status === 404 && path === chatsPath + chatId)) {
      if (mounted.current) onExpired();
      throw new Error("Срок хранения чата истёк.");
    }
    if (turn && [400, 401, 403, 409, 413].includes(response.status)) return response;
    if (response.status === 401) throw new Error("Доступ отклонён. Проверьте подключение.");
    if (response.status === 409) throw new Error("Чат изменился. Проверьте подключение.");
    if (response.status === 404) return response;
    if (!response.ok) throw new Error("Сервер недоступен.");
    return response;
  }

  async function verifyCapabilities() {
    const health = await verify(target);
    if (health.capabilities[1] !== "interview") {
      throw new Error("Обновите " + server + " для поддержки интервью.");
    }
    if (status?.vacancy && health.capabilities[2] !== "letter") throw new Error(updateRequired);
  }

  async function saveLetter(text: string, expectedRevision: number) {
    if (!status || running.current) throw new Error("Проверьте статус чата.");
    running.current = true;
    setBusy(true);
    try {
      await verifyCapabilities();
      const response = await request(chatsPath + chatId + "/letter", { text, expectedRevision });
      if (!response.ok) throw new Error("Чат изменился.");
      const saved = await response.json() as Chat | Status;
      if (!mounted.current) throw new Error("Чат закрыт.");
      setStatus(saved);
      onActivity(saved.expires);
      setProgress("");
    } catch (error) {
      if (!mounted.current) throw error;
      setFailed(true);
      const current = await readStatus();
      if (!mounted.current) throw error;
      setFailed(false);
      setStatus(current);
      setProgress("");
      onActivity(current.expires);
      if (current.letter?.text !== text) throw error;
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  async function clearPending(operationId: string, rejected = false) {
    await navigator.locks.request(key, async () => {
      const current = (await chrome.storage.session.get(key))[key] as Draft | undefined;
      if (current?.operationId !== operationId) return;
      if (current.text && (rejected || current.retry)) {
        await withDevice(target, () => chrome.storage.session.set({ [key]: { text: current.text } }));
      } else {
        await chrome.storage.session.remove(key);
      }
    });
  }

  async function readStatus(operationId?: string) {
    const path = operationId ? operationPath(chatId, operationId) : chatsPath + chatId;
    for (let attempt = 0; attempt < 3 && mounted.current; attempt++) {
      const health = await verify(target);
      const response = await request(path);
      if (response.status !== 404) {
        const saved = await response.json() as Chat | Status;
        if (saved.vacancy && health.capabilities[2] !== "letter") throw new Error(updateRequired);
        return saved;
      }
      if (!operationId) throw new Error("Чат не найден.");
      if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 750));
    }
    // The original POST can still be in flight after the panel reopens.
    throw new Error("Ожидаем подтверждения сервера.");
  }

  async function acknowledge(saved: Status, operationId: string, retry?: boolean) {
    if (!retry) setText("");
    await clearPending(operationId);
    // A different device may have advanced the chat since this operation finished.
    return saved.latest !== saved.turn.operationId;
  }

  async function recover(draft?: Draft) {
    let operationId = draft?.operationId;
    for (let attempt = 0; attempt < 34 && mounted.current; attempt++) {
      const saved = await readStatus(operationId);
      if (!mounted.current) return;
      onActivity(saved.expires);
      if (!("events" in saved)) {
        setStatus(saved);
        setProgress("");
        return;
      }
      if (operationId) {
        const stale = await acknowledge(saved, operationId, draft?.retry);
        operationId = undefined;
        if (stale) continue;
      }
      setStatus(saved);
      setPartial("");
      setNotice(saved.events.find(event => event.type === "progress" && event.notice)?.notice);
      const last = saved.events.at(-1)!;
      if (last.type === "done" || last.type === "error") {
        setProgress(completionMessage(last));
        return;
      }
      setProgress("Готовим ответ…");
      setPartial(saved.events.map(event => event.text ?? "").join(""));
      await new Promise(resolve => setTimeout(resolve, 750));
    }
    throw new Error("Ожидаем подтверждения сервера.");
  }

  async function run(turn?: Turn) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setFailed(false);
    try {
      if (!turn) {
        const draft = (await chrome.storage.session.get(key))[key] as Draft | undefined;
        setText(draft?.text ?? "");
        await recover(draft);
        return;
      }
      if (unsupported) return;
      turn.languages = choices;
      const selected = await savedModel(target);
      if (selected) {
        turn.selection = { provider: selected.provider, model: selected.model };
        turn.limits = selected.limits;
      }
      await verifyCapabilities();
      const pending = await navigator.locks.request(key, async () => {
        const previous = (await chrome.storage.session.get(key))[key] as Draft | undefined;
        if (previous?.operationId) throw new Error("Проверьте статус отправленного сообщения.");
        const draft = turn.action === "retry"
          ? { text: previous?.text ?? "", operationId: turn.operationId, retry: true }
          : { text: turn.text, operationId: turn.operationId };
        await withDevice(target, () => chrome.storage.session.set({ [key]: draft }));
        return draft;
      });
      setPartial("");
      setNotice(undefined);
      setProgress("Отправляем сообщение…");
      try {
        const response = await request(chatsPath + chatId + "/turns", turn, selected?.apiKey);
        if (!response.ok) {
          await clearPending(turn.operationId, true);
          if (response.status === 413) {
            setProgress("История чата достигла предельного размера. Создайте новый чат для этой вакансии.");
            return;
          }
          setFailed(true);
          setProgress("Сервер отклонил сообщение. Проверьте статус чата.");
          return;
        }
        const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
        let pending = "";
        let sequence = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          const lines = (pending + chunk.value).split("\n");
          pending = lines.pop()!;
          for (const line of lines) {
            const event = JSON.parse(line) as Event;
            if (event.chatId !== chatId || event.operationId !== turn.operationId || event.sequence !== sequence++) {
              throw new Error("Нарушена последовательность событий.");
            }
            if (event.type === "progress" && event.notice) setNotice(event.notice);
            if (event.type === "progress") setProgress("Готовим ответ…");
            if (event.type === "delta") setPartial(value => value + event.text);
            if (event.type === "usage") setProgress("Сохраняем ответ…");
            if (event.type === "error") reportExtensionError("panel.turn");
          }
        }
      } catch {
        // A lost response can still represent a committed turn.
        reportExtensionError("panel.stream");
        setProgress("Проверяем статус…");
      }
      if (mounted.current) {
        await recover(pending);
        setEdits({});
      }
    } catch (error) {
      setFailed(true);
      setProgress(error instanceof Error ? error.message : "Не удалось проверить статус.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    mounted.current = true;
    void run();
    return () => { mounted.current = false; };
  }, []);

  function answer(value: string, decision?: Decision) {
    void run({ action: "answer", operationId: crypto.randomUUID(), expectedRevision: status?.revision ?? 0,
      text: value, decision });
  }

  function language(field: keyof LanguageChoices, label: string) {
    const options = simulated && (field === "interview" || status?.vacancy) ? simulatorLanguages : languages;
    return <label>{label}
      <select value={choices[field]} disabled={busy} onChange={event =>
        setEdits({ ...edits, [field]: event.target.value as Language })}>
        {!Object.hasOwn(options, choices[field]) &&
          <option value={choices[field]} disabled>{languages[choices[field]]}</option>}
        {Object.entries(options).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
      </select>
    </label>;
  }

  async function decide(action: LearningDecision["action"], candidate: string, batch?: Merge) {
    if (!status || running.current) return;
    running.current = true;
    setBusy(true);
    setProgress("Обновляем профиль…");
    try {
      await verifyCapabilities();
      const selected = batch?.selection && !batch.candidates ? await savedModel(target) : undefined;
      if (batch?.selection && !batch.candidates && !selected) {
        setProgress("Выберите модель для повторного анализа ответов.");
        return;
      }
      const result = await request(chatsPath + chatId + "/decisions", {
        action, id: candidate, expectedRevision: status.revision,
        selection: selected && { provider: selected.provider, model: selected.model }, limits: selected?.limits,
      }, selected?.apiKey);
      if (!result.ok) throw new Error("Profile update failed");
      const saved = await result.json() as Chat;
      if (!mounted.current) return;
      setStatus(saved);
      onActivity(saved.expires);
      setProgress(action === "decline" ? "Факт пропущен" : "Решение сохранено");
    } catch {
      setFailed(true);
      setProgress("Проверьте статус обновления профиля.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  function learning() {
    if (!status || status.active || failed) return null;
    return <>
      {status.merges?.map(batch => <div key={batch.letter}>
        <p>Письмо сохранено. Обновление профиля ожидает завершения.</p>
        {batch.notice && <p role="alert">{batch.notice}</p>}
        <button type="button" disabled={busy} onClick={() => void decide("retry", batch.letter, batch)}>
          Повторить обновление профиля
        </button>
      </div>)}
      {status.reviews?.map(({ fact, target, conflict, linked }) => <div key={fact.id} className="fact">
        <p>{conflict ? "Уточните факт в профиле" : "Сохранить в профиле опыта?"}</p>
        {conflict && target && <p>В профиле — {target.value}</p>}
        <p>{fact.negative && fact.requirement && <span>{fact.requirement} — </span>}{fact.value}</p>
        {fact.sensitive && <small>Уровень раскрытия — Private. Разрешение на включение в письмо даётся отдельно.</small>}
        {linked && <p>Измените факт и проверьте связанные истории в редакторе профиля.</p>}
        <div className="decisions">
          {!linked && <button type="button" disabled={busy} onClick={() => void decide(conflict ? "replace" : "save", fact.id)}>
            {conflict ? "Заменить факт" : "Сохранить факт"}
          </button>}
          <button type="button" disabled={busy} onClick={() => void decide("decline", fact.id)}>
            {declineLabel(linked, conflict)}
          </button>
        </div>
      </div>)}
    </>;
  }

  function actions() {
    if (failed) return <button type="button" onClick={() => void run()}>Проверить статус</button>;
    if (status && "events" in status && status.events.at(-1)?.type === "error") {
      return <button type="button" disabled={blocked} onClick={() => void run({
        action: "retry", operationId: crypto.randomUUID(), expectedRevision: status.revision,
        retryOf: status.turn.operationId, text: status.turn.text, decision: status.turn.decision,
      })}>Повторить</button>;
    }
    if (decision && decision !== "question") {
      return <div className="decisions">{Object.entries(decisions[decision]).map(([action, label]) =>
        <button key={action} type="button" disabled={blocked} onClick={() => answer(label, action as Decision)}>
          {label}
        </button>)}</div>;
    }
    return <form onSubmit={event => {
      event.preventDefault();
      answer(text);
    }}>
      {!status?.messages.length && <button type="button" disabled={blocked || !!text.trim()}
        onClick={() => answer("Начать интервью")}>Начать интервью</button>}
      {status?.interview?.assumption && <div className="decisions">
        <button type="button" disabled={blocked || !!text.trim()} onClick={() => answer("Да")}>Подтвердить</button>
        <button type="button" disabled={blocked || !!text.trim()} onClick={() => answer("Нет")}>Не подтверждаю</button>
      </div>}
      {!status?.letter && status?.vacancy && <button type="button" disabled={blocked || !!text.trim()}
        onClick={() => answer(generateNow)}>{generateNow}</button>}
      <label htmlFor="message">Сообщение</label>
      <textarea id="message" value={text} maxLength={2000} disabled={busy} required
        onChange={event => {
          const value = event.target.value;
          setText(value);
          void navigator.locks.request(key, () => withDevice(target, () => chrome.storage.session.set({ [key]: { text: value } })));
        }} />
      <button type="submit" disabled={blocked || !text.trim()}>
        {status?.letter && !decision ? "Изменить письмо" : "Отправить"}
      </button>
      {status?.interview?.current && <button type="button" disabled={blocked || !!text.trim()}
        onClick={() => answer("Пропустить")}>Пропустить</button>}
    </form>;
  }

  return <section>
    <h2>{chat.title}</h2>
    <p>{chat.employer}</p>
    <div className="languages">
      {language("interview", "Язык интервью")}
      {language("letter", "Язык письма")}
    </div>
    {unsupported && <p>Выберите русский, английский, язык вакансии или подключите модель.</p>}
    {status?.messages.map((message, index) => <p key={index} className={message.role}>{message.text}</p>)}
    {partial && <p className="assistant">{partial}</p>}
    {notice && <p role="alert">{notice}</p>}
    <output>{progress}</output>
    {status?.usage ? <small>Токены · вход {status.usage.input ?? "—"} · выход {status.usage.output ?? "—"} · из кэша {status.usage.cached ?? "—"}
      {status.usage.incomplete.length > 0 && " · данные неполные"}</small> :
      status && status.calls > 0 && <small>Вызовов симулятора: {status.calls}</small>}
    {status?.warning && <p role="alert">{status.warning}</p>}
    {status?.letter && status.vacancy && <Letter target={target} tab={tab} chat={chat} storageKey={key + "/letter"}
      saved={status.letter.text} revision={status.revision} busy={busy} onSave={saveLetter} />}
    {learning()}
    {actions()}
  </section>;
}
