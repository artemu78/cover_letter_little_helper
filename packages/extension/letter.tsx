import { useEffect, useState } from "react";
import { letterLimit, type ChatSummary } from "@helper/contracts";
import { insert } from "./insertion.ts";
import { type Target, withDevice } from "./connection.ts";

interface Props {
  target: Target;
  tab: chrome.tabs.Tab;
  chat: ChatSummary;
  storageKey: string;
  saved: string;
  revision: number;
  busy: boolean;
  onSave: (text: string, revision: number) => Promise<void>;
}

interface Draft {
  text: string;
  revision: number;
}

export function Letter({ target, tab, chat, storageKey, saved, revision, busy, onSave }: Readonly<Props>) {
  const [draft, setDraft] = useState<Draft>();
  const [ready, setReady] = useState(false);
  const text = draft?.text ?? saved;
  const changed = !!draft && draft.revision !== revision && text !== saved;
  const [notice, setNotice] = useState("");
  const [matching, setMatching] = useState(false);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let active = true;
    void navigator.locks.request(storageKey, async () => {
      const current = (await chrome.storage.session.get(storageKey))[storageKey] as Draft | undefined;
      if (!active) return;
      setDraft(current);
      setReady(true);
    }).catch(() => {
      if (!active) return;
      setReady(true);
      setNotice("Не удалось восстановить черновик.");
    });
    return () => { active = false; };
  }, [storageKey]);

  function update(next?: Draft) {
    setDraft(next);
    setNotice("");
    void navigator.locks.request(storageKey, async () => {
      if (next) return withDevice(target, () => chrome.storage.session.set({ [storageKey]: next }));
      const current = (await chrome.storage.session.get(storageKey))[storageKey] as Draft | undefined;
      if (current?.revision === draft?.revision && current?.text === draft?.text) {
        await chrome.storage.session.remove(storageKey);
      }
    }).catch(() => setNotice("Не удалось сохранить черновик в Chrome."));
  }

  useEffect(() => {
    if (!chat.site) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      const match = await insert(tab, chat).catch(() => false);
      if (!active) return;
      setMatching(match);
      timer = setTimeout(check, 750);
    }
    void check();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [tab, chat]);

  async function act(action: "save" | "copy" | "insert") {
    setWorking(true);
    setNotice("");
    try {
      if (action === "save") {
        await onSave(text, draft!.revision);
        update();
        setNotice("Письмо сохранено");
      } else if (action === "copy") {
        await navigator.clipboard.writeText(text);
        setNotice("Скопировано");
      } else {
        const filled = await insert(tab, chat, text);
        setMatching(filled);
        setNotice(filled ? "Письмо вставлено" : "Проверьте вакансию и поле письма.");
      }
    } catch {
      setNotice("Не удалось выполнить действие. Проверьте подключение и актуальность чата.");
    } finally {
      setWorking(false);
    }
  }

  return <fieldset className="letter" disabled={working || !ready}>
    <label htmlFor="letter">Сопроводительное письмо</label>
    <textarea id="letter" value={text} rows={8} maxLength={letterLimit} disabled={busy} onChange={event => {
      const value = event.target.value;
      update(value === saved ? undefined : { text: value, revision: draft?.revision ?? revision });
    }} />
    {changed && <div>
      <p role="alert">Письмо изменилось. Выберите, какую версию оставить.</p>
      <p>{saved}</p>
      <div className="decisions">
        <button type="button" disabled={busy} onClick={() => update()}>Загрузить сохранённое</button>
        <button type="button" disabled={busy} onClick={() => update({ text, revision })}>Оставить мой текст</button>
      </div>
    </div>}
    <div className="decisions">
      <button type="button" disabled={busy || changed || text === saved || !text.trim()} onClick={() => void act("save")}>
        Сохранить письмо
      </button>
      <button type="button" disabled={changed || !text.trim()} onClick={() => void act("copy")}>Копировать</button>
      {matching && <button type="button" disabled={changed || !text.trim()} onClick={() => void act("insert")}>
        Вставить в форму
      </button>}
    </div>
    {notice && <output>{notice}</output>}
  </fieldset>;
}
