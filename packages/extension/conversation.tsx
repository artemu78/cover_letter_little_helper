import { useEffect, useRef, useState } from "react";
import { chatsPath, endpoint, operationPath, type Event, type Status, type Turn, type Chat, type ChatSummary } from "@helper/contracts";
import { savedModel, verify } from "./connection.ts";

const failures = {
  invalidKey: "Проверьте API-ключ провайдера.",
  provider: "Ошибка провайдера. Проверьте модель и доступ.",
  context: "Выберите модель с большим контекстом.",
  incomplete: "Провайдер не завершил ответ.",
};

function completionMessage(event: Event) {
  if (event.type === "done") return "Ответ сохранён";
  if (event.failure) return failures[event.failure];
  return "Не удалось подтвердить завершение запроса.";
}

interface Draft {
  text: string;
  operationId?: string;
}

export function Conversation({ id, token, chat, windowId, onActivity, onExpired }: {
  id: string; token: string; chat: ChatSummary; windowId: number;
  onActivity: (expires: number) => void; onExpired: () => void;
}) {
  const chatId = chat.id;
  const key = endpoint + "/" + id + "/conversation/" + windowId + "/" + chatId;
  const [status, setStatus] = useState<Chat | Status>();
  const [text, setText] = useState("");
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(true);
  const running = useRef(false);
  const [failed, setFailed] = useState(false);
  const [partial, setPartial] = useState("");
  const mounted = useRef(false);

  async function request(path: string, turn?: Turn, apiKey?: string) {
    await verify(id);
    const response = await fetch(endpoint + path, {
      method: turn ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json", "X-Deployment-Id": id, Authorization: "Bearer " + token,
        ...(apiKey && { "X-Provider-Key": apiKey }),
      },
      credentials: "omit", redirect: "error", cache: "no-store",
      body: turn && JSON.stringify(turn),
      signal: AbortSignal.timeout(20000),
    });
    if (response.status === 401) throw new Error("Доступ отклонён. Проверьте подключение.");
    if (response.status === 409) throw new Error("Чат изменился. Проверьте подключение.");
    if (response.status === 410) {
      if (mounted.current) onExpired();
      throw new Error("Срок хранения чата истёк.");
    }
    if (response.status === 404) return response;
    if (!response.ok) throw new Error("Сервер недоступен.");
    return response;
  }

  async function clearPending(operationId: string, unsent?: string) {
    await navigator.locks.request(key, async () => {
      const current = (await chrome.storage.session.get(key))[key] as Draft | undefined;
      if (current?.operationId !== operationId) return;
      if (unsent) await chrome.storage.session.set({ [key]: { text: unsent } });
      else await chrome.storage.session.remove(key);
    });
  }

  async function recover(draft?: Draft) {
    let operationId = draft?.operationId;
    for (let attempt = 0; attempt < 20 && mounted.current; attempt++) {
      const path = operationId ? operationPath(chatId, operationId) : chatsPath + chatId;
      const response = await request(path);
      if (!mounted.current) return;
      if (response.status === 404) {
        if (operationId && attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 750));
          continue;
        }
        if (operationId) {
          await clearPending(operationId, draft?.text);
          return recover();
        }
        throw new Error("Чат не найден.");
      }
      const saved = await response.json() as Chat | Status;
      if (mounted.current) onActivity(saved.expires);
      if (!("events" in saved)) {
        setStatus(saved);
        setProgress("");
        return;
      }
      if (operationId) {
        setText("");
        await clearPending(operationId);
        operationId = undefined;
      }
      setStatus(saved);
      setPartial("");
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
      const selected = await savedModel(id);
      if (selected) turn.selection = { provider: selected.provider, model: selected.model };
      const pending = { text: turn.text, operationId: turn.operationId };
      await navigator.locks.request(key, async () => {
        const previous = (await chrome.storage.session.get(key))[key] as Draft | undefined;
        if (previous?.operationId) throw new Error("Проверьте статус отправленного сообщения.");
        await chrome.storage.session.set({ [key]: pending });
      });
      setPartial("");
      setProgress("Отправляем сообщение…");
      try {
        const response = await request(chatsPath + chatId + "/turns", turn, selected?.apiKey);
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
            if (event.type === "progress") setProgress("Готовим ответ…");
            if (event.type === "delta") setPartial(value => value + event.text);
            if (event.type === "usage") setProgress("Сохраняем ответ…");
          }
        }
      } catch {
        // A lost response can still represent a committed turn.
        setProgress("Проверяем статус…");
      }
      if (mounted.current) await recover(pending);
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

  function actions() {
    if (failed) return <button type="button" onClick={() => void run()}>Проверить статус</button>;
    if (status && "events" in status && status.events.at(-1)?.type === "error") {
      return <button type="button" disabled={busy} onClick={() => void run({
        action: "retry", operationId: crypto.randomUUID(), expectedRevision: status.revision,
        retryOf: status.turn.operationId, text: status.turn.text,
      })}>Повторить</button>;
    }
    return <form onSubmit={event => {
      event.preventDefault();
      void run({ action: "answer", operationId: crypto.randomUUID(), expectedRevision: status?.revision ?? 0, text });
    }}>
      <label htmlFor="message">Сообщение</label>
      <textarea id="message" value={text} maxLength={2000} disabled={busy} required
        onChange={event => {
          const value = event.target.value;
          setText(value);
          void navigator.locks.request(key, () => chrome.storage.session.set({ [key]: { text: value } }));
        }} />
      <button type="submit" disabled={busy || !text.trim()}>Отправить</button>
    </form>;
  }

  return <section>
    <h2>{chat.title}</h2>
    <p>{chat.employer}</p>
    {status?.messages.map((message, index) => <p key={index} className={message.role}>{message.text}</p>)}
    {partial && <p className="assistant">{partial}</p>}
    <output>{progress}</output>
    {status?.usage ? <small>Токены · вход {status.usage.input ?? "—"} · выход {status.usage.output ?? "—"} · из кэша {status.usage.cached ?? "—"}
      {status.usage.incomplete.length > 0 && " · данные неполные"}</small> :
      status && status.calls > 0 && <small>Вызовов симулятора: {status.calls}</small>}
    {actions()}
  </section>;
}
