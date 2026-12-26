import { useEffect, useRef, useState } from "react";
import { chatCollection, isVacancy, type ChatSummary, type Vacancy } from "@helper/contracts";
import { type Target, scope, confirmedExpired, key as deploymentKey, profileRequest, withDevice } from "./connection.ts";
import { capture, captureKey, identify } from "./vacancy.ts";
import { Conversation } from "./conversation.tsx";

function useActiveTab() {
  const [tab, setTab] = useState<chrome.tabs.Tab>();
  useEffect(() => {
    let request = 0;
    async function refresh() {
      const current = ++request;
      const [active] = await chrome.tabs.query({ currentWindow: true, active: true });
      if (current === request) setTab(previous =>
        previous?.id === active?.id && previous?.url === active?.url ? previous : active);
    }
    const updated = (_: number, change: { url?: string }, active: chrome.tabs.Tab) => {
      if (active.active && change.url) void refresh();
    };
    void refresh();
    chrome.tabs.onActivated.addListener(refresh);
    chrome.tabs.onUpdated.addListener(updated);
    return () => {
      request++;
      chrome.tabs.onActivated.removeListener(refresh);
      chrome.tabs.onUpdated.removeListener(updated);
    };
  }, []);
  return tab;
}

type Capture = Awaited<ReturnType<typeof capture>>;

interface NavigationProps {
  target: Target;
  token: string;
  ready: boolean;
  simulated: boolean;
}

export function Navigation(props: Readonly<NavigationProps>) {
  const tab = useActiveTab();
  if (!tab) return null;
  return <VacancyChat key={tab.id + "/" + tab.url} tab={tab} {...props} />;
}

function VacancyChat({ tab, target, token, ready, simulated }: Readonly<NavigationProps & { tab: chrome.tabs.Tab }>) {
  const identity = identify(tab.url);
  const [history, setHistory] = useState<ChatSummary[]>([]);
  const [chat, setChat] = useState<ChatSummary>();
  const selection = useRef(0);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [pasting, setPasting] = useState(!identity);
  const [description, setDescription] = useState("");
  const [employer, setEmployer] = useState("");
  const [title, setTitle] = useState("");
  const id = scope(target);
  const last = "last-chat/" + id;
  const panelTab = tab.url?.startsWith(chrome.runtime.getURL(""));
  const pasted = "pasted/" + tab.id + "/" + id;

  async function prune(live: ChatSummary[], session: Record<string, unknown>, previousLast: unknown) {
    const active = new Set(live.map(item => item.id));
    const prefix = deploymentKey(target) + "/conversation/";
    const candidates = new Map<string, string>();
    for (const name of Object.keys(session)) {
      if (name.startsWith(prefix)) candidates.set(name, name.slice(prefix.length).split("/")[1]);
      if (!name.startsWith("pasted/") || !name.endsWith("/" + id)) continue;
      const previous = session[name] as { id: string } | undefined;
      if (previous?.id) candidates.set(name, previous.id);
    }
    if (typeof previousLast === "string") candidates.set(last, previousLast);
    const expired = new Set<string>();
    for (const chatId of new Set(candidates.values())) {
      if (!active.has(chatId) && await confirmedExpired(target, token, chatId)) expired.add(chatId);
    }
    if (!expired.size) return;
    await withDevice(target, async () => {
      const keys = [...candidates.keys()].filter(name => name !== last && expired.has(candidates.get(name)!));
      const current = await chrome.storage.session.get(keys);
      const unchanged = keys.filter(name => JSON.stringify(current[name]) === JSON.stringify(session[name]));
      await chrome.storage.session.remove(unchanged);
      if (typeof previousLast === "string" && expired.has(previousLast) &&
          (await chrome.storage.local.get(last))[last] === previousLast) await chrome.storage.local.remove(last);
    });
  }

  useEffect(() => {
    if (!history.length) return;
    const earliest = Math.min(...history.map(item => item.expires));
    const timer = setTimeout(() => {
      const now = Date.now();
      const remaining = history.filter(item => item.expires > now);
      setHistory(remaining);
      if (chat && chat.expires <= now) select();
      const generation = selection.current;
      // Another device may have moved the deadline. Only prune after a
      // successful read of the authoritative list.
      void load().then(list => {
        const renewed = list.find(item => item.id === chat?.id);
        if (renewed && chat && chat.expires <= now && generation === selection.current) select(renewed);
      }).catch(() => {});
    }, Math.max(0, earliest - Date.now()));
    return () => clearTimeout(timer);
  }, [history, chat]);

  function select(next?: ChatSummary) {
    selection.current++;
    setChat(next);
    setPasting(!next && !identity);
    setError("");
    if (next && panelTab) void withDevice(target, () => chrome.storage.local.set({ [last]: next.id }));
    if (next && next.site && !panelTab) void chrome.storage.session.remove(pasted);
    if (next && !next.site && !panelTab) {
      void withDevice(target, () => chrome.storage.session.set({ [pasted]: { url: tab.url, id: next.id } }));
    }
  }

  function updateActivity(expires: number) {
    if (!chat || !expires || chat.expires === expires) return;
    const updated = { ...chat, expires };
    setChat(updated);
    setHistory(items => [updated, ...items.filter(item => item.id !== chat.id)]
      .sort((a, b) => b.expires - a.expires));
  }

  async function load() {
    const [session, local] = await Promise.all([chrome.storage.session.get(null), chrome.storage.local.get(last)]);
    const list = await profileRequest<ChatSummary[]>(target, token, chatCollection);
    await prune(list, session, local[last]);
    setHistory(list);
    return list;
  }

  function matching(list: ChatSummary[]) {
    return identity && list.find(item => item.site === identity.site && item.vacancyId === identity.vacancyId);
  }

  async function create(vacancy: Vacancy) {
    const next = await profileRequest<ChatSummary>(target, token, chatCollection, vacancy);
    setHistory(items => [next, ...items]);
    select(next);
    setDescription("");
    setTitle("");
    setEmployer("");
  }

  async function start(result: Capture, list: ChatSummary[]) {
    if ("error" in result) {
      setError(result.error);
      setPasting(true);
      return;
    }
    const found = matching(list);
    if (found) select(found);
    else await create(result.vacancy);
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Не удалось открыть чат.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let active = true;
    const key = captureKey(tab.id!);
    async function receive() {
      await navigator.locks.request(key, async () => {
        const [list, session, local] = await Promise.all([
          load(), chrome.storage.session.get([key, pasted]), chrome.storage.local.get(last),
        ]);
        if (!active) return;
        const pending = session[key] as { url?: string; result: Capture; time: number } | undefined;
        if (pending && pending.url === tab.url && Date.now() - pending.time < 60000) {
          await chrome.storage.session.remove(key);
          if (!active) return;
          const current = await chrome.tabs.get(tab.id!);
          if (active && current.active && current.url === tab.url) await start(pending.result, list);
          return;
        }
        const previous = session[pasted] as { url?: string; id: string } | undefined;
        const selected = panelTab ? list.find(item => item.id === local[last]) :
          list.find(item => previous?.url === tab.url && item.id === previous?.id) ?? matching(list);
        select(selected);
        if (!selected && !identity) setError("Вставьте описание вакансии вручную.");
      });
    }
    function changed(changes: Record<string, chrome.storage.StorageChange>, area: string) {
      if (area === "session" && changes[key]?.newValue) void run(receive);
    }
    chrome.storage.onChanged.addListener(changed);
    void run(receive);
    return () => {
      active = false;
      chrome.storage.onChanged.removeListener(changed);
    };
  }, []);

  const vacancy = {
    title: title.trim() || description.trim().split("\n")[0].slice(0, 300),
    employer: employer.trim() || "Работодатель не указан",
    description: description.trim(),
  };
  return <section className="navigation">
    <details onToggle={event => {
      if (event.currentTarget.open) void run(async () => { await load(); });
    }}>
      <summary>История</summary>
      {history.length === 0 && <p>Нет активных чатов.</p>}
      {history.map(item => <button type="button" key={item.id} disabled={busy}
        aria-current={item.id === chat?.id} onClick={() => select(item)}>{item.title} · {item.employer}</button>)}
    </details>
    {identity && <button type="button" disabled={busy} onClick={() => void run(async () => {
      const result = await capture(tab);
      await start(result, chat ? [] : await load());
    })}>{chat ? "Начать новый чат" : "Начать интервью"}</button>}
    {error && <output>{error}</output>}
    <button type="button" disabled={busy} onClick={() => setPasting(!pasting)}>Вставить вакансию</button>
    {pasting &&
      <form onSubmit={event => {
        event.preventDefault();
        void run(() => create(vacancy));
      }}>
        <label htmlFor="vacancy">Описание вакансии</label>
        <textarea id="vacancy" disabled={busy} required maxLength={30000} value={description}
          onChange={event => setDescription(event.target.value)} />
        <label htmlFor="title">Название вакансии</label>
        <input id="title" maxLength={300} value={title} onChange={event => setTitle(event.target.value)} />
        <label htmlFor="employer">Работодатель</label>
        <input id="employer" maxLength={300} value={employer} onChange={event => setEmployer(event.target.value)} />
        <button type="submit" disabled={busy || !isVacancy(vacancy)}>Создать чат</button>
      </form>}
    {chat && ready && <Conversation key={chat.id} target={target} token={token} chat={chat} simulated={simulated}
      tab={tab} onActivity={updateActivity}
      onExpired={() => {
        setHistory(items => items.filter(item => item.id !== chat.id));
        select();
      }} />}
  </section>;
}
