import { useEffect, useState } from "react";
import { letterLimit, type ChatSummary } from "@helper/contracts";
import { insert } from "./insertion.ts";

interface Props {
  tab: chrome.tabs.Tab;
  chat: ChatSummary;
  saved: string;
  busy: boolean;
  onSave: (text: string) => Promise<void>;
}

export function Letter({ tab, chat, saved, busy, onSave }: Readonly<Props>) {
  const [text, setText] = useState(saved);
  const [notice, setNotice] = useState("");
  const [matching, setMatching] = useState(false);
  const [working, setWorking] = useState(false);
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
        await onSave(text);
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

  return <fieldset className="letter" disabled={working}>
    <label htmlFor="letter">Сопроводительное письмо</label>
    <textarea id="letter" value={text} rows={8} maxLength={letterLimit} onChange={event => {
      setText(event.target.value);
      setNotice("");
    }} />
    <div className="decisions">
      <button type="button" disabled={busy || text === saved || !text.trim()} onClick={() => void act("save")}>
        Сохранить письмо
      </button>
      <button type="button" disabled={!text.trim()} onClick={() => void act("copy")}>Копировать</button>
      {matching && <button type="button" disabled={!text.trim()} onClick={() => void act("insert")}>
        Вставить в форму
      </button>}
    </div>
    {notice && <output>{notice}</output>}
  </fieldset>;
}
