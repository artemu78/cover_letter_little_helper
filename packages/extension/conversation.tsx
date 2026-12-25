import { useEffect, useRef, useState } from "react";
import { chatsPath, endpoint, operationPath, type Event, type Status, type Turn } from "@helper/contracts";
import { savedModel, verify } from "./connection.ts";

const failures = {
  invalidKey: "Проверьте API-ключ провайдера.",
  provider: "Ошибка провайдера. Проверьте модель и доступ.",
  context: "Выберите модель с большим контекстом.",
  incomplete: "Провайдер не завершил ответ.",
};

interface Pointer {
  chatId: string;
  operationId: string;
  previousId?: string;
}

function completionMessage(event: Event) {
  if (event.type === "done") return "Ответ сохранён";
  if (event.failure) return failures[event.failure];
  return "Не удалось подтвердить завершение запроса.";
}

export function Conversation({ id, token }: { id: string; token: string }) {
  const key = endpoint + "/" + id + "/conversation";
  const [status, setStatus] = useState<Status>();
  const [text, setText] = useState("");
  const [progress, setProgress] = useState("");
  const [busy, setBusy] = useState(true);
  const running = useRef(false);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState(false);
  const [partial, setPartial] = useState("");
  const [controller] = useState(() => new AbortController());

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
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20000)]),
    });
    if (response.status === 401) throw new Error("Доступ отклонён. Проверьте подключение.");
    if (response.status === 409) throw new Error("Чат изменился. Проверьте подключение.");
    if (response.status === 410) {
      setExpired(true);
      throw new Error("Срок хранения чата истёк.");
    }
    if (response.status === 404) return response;
    if (!response.ok) throw new Error("Сервер недоступен.");
    return response;
  }

  async function recover(pointer: Pointer) {
    const { chatId, operationId } = pointer;
    for (let attempt = 0; attempt < 20; attempt++) {
      const response = await request(operationPath(chatId, operationId));
      if (response.status === 404) {
        if (attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 750));
          continue;
        }
        await navigator.locks.request(key, async () => {
          const current = (await chrome.storage.local.get(key))[key] as Pointer;
          if (current?.operationId !== operationId) return;
          if (pointer.previousId) {
            await chrome.storage.local.set({ [key]: { chatId, operationId: pointer.previousId } });
          } else await chrome.storage.local.remove(key);
        });
        setProgress("Операция не найдена. Проверьте статус перед отправкой.");
        setFailed(true);
        return;
      }
      const saved = await response.json() as Status;
      setText("");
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
      const previous = (await chrome.storage.local.get(key))[key] as Pointer | undefined;
      if (!turn) {
        if (previous) await recover(previous);
        else setProgress("");
        return;
      }
      const chatId = previous?.chatId ?? crypto.randomUUID();
      const selected = await savedModel(id);
      if (selected) turn.selection = { provider: selected.provider, model: selected.model };
      const pointer = { chatId, operationId: turn.operationId, previousId: previous?.operationId };
      await navigator.locks.request(key, async () => {
        const current = (await chrome.storage.local.get(key))[key] as Pointer | undefined;
        if (current?.operationId !== status?.turn.operationId) {
          throw new Error("Чат изменился. Проверьте статус.");
        }
        await chrome.storage.local.set({ [key]: pointer });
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
      await recover(pointer);
    } catch (error) {
      setFailed(true);
      setProgress(error instanceof Error ? error.message : "Не удалось проверить статус.");
    } finally {
      running.current = false;
      setBusy(false);
    }
  }

  useEffect(() => {
    void run();
    return () => controller.abort();
  }, []);

  function actions() {
    if (expired) return <button type="button" onClick={async () => {
      await chrome.storage.local.remove(key);
      setStatus(undefined);
      setExpired(false);
      setFailed(false);
      setProgress("");
    }}>Начать новый чат</button>;
    if (failed) return <button type="button" onClick={() => void run()}>Проверить статус</button>;
    if (status?.events.at(-1)?.type === "error") {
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
        onChange={event => setText(event.target.value)} />
      <button type="submit" disabled={busy || !text.trim()}>Отправить</button>
    </form>;
  }

  return <section>
    <h2>Чат</h2>
    {status?.messages.map((message, index) => <p key={index} className={message.role}>{message.text}</p>)}
    {partial && <p className="assistant">{partial}</p>}
    <output>{progress}</output>
    {status?.usage ? <small>Токены · вход {status.usage.input ?? "—"} · выход {status.usage.output ?? "—"} · из кэша {status.usage.cached ?? "—"}
      {status.usage.incomplete.length > 0 && " · данные неполные"}</small> :
      status && <small>Вызовов симулятора: {status.calls}</small>}
    {actions()}
  </section>;
}
