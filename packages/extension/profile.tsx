import { useEffect, useState } from "react";
import {
  profilePath, previewPath, approvePath, exportPath, providers, levels, changedLinks, factLabels,
  type Fact, type Profile, type Preview, type Story, type Proposal,
} from "@helper/contracts";
import { type Target, scope, ConnectionError, profileRequest, providerRequest, savedModel, withDevice, type DeviceModel } from "./connection.ts";
import { extract } from "./cv.ts";
import { storeOriginal } from "./cv-store.ts";

const changes = { addition: "Добавление", change: "Изменение", contradiction: "Противоречие" };

type Draft = Preview | Profile;
interface EditorProps {
  draft: Draft;
  profile: Profile;
  update: (draft: Draft) => void;
  busy: boolean;
}

function Editor({ draft, profile, update, busy }: EditorProps) {
  const facts = new Map(profile.facts.map(fact => [fact.id, fact]));
  for (const fact of draft.facts) {
    if (!("decision" in fact) || fact.decision !== "keep") facts.set(fact.id, fact);
  }
  const roles = [...facts.values()].filter(fact => fact.kind === "role");
  const changeFact = (id: string, patch: Partial<Proposal>) => {
    const next = draft.facts.map(fact => fact.id === id ? { ...fact, ...patch } : fact);
    update({ ...draft, facts: next, stories: draft.stories.map(story =>
      story.factIds.includes(id) ? { ...story, reviewed: false } : story) } as Draft);
  };
  const changeStory = (id: string, patch: Partial<Story>) => {
    update({ ...draft, stories: draft.stories.map(story => story.id === id ? { ...story, ...patch } : story) });
  };
  return <fieldset disabled={busy}>
    <legend>Факты опыта</legend>
    {draft.facts.map((fact, index) => {
      const previous = profile.facts.find(item => item.id === fact.id);
      const proposal = "change" in fact ? fact : undefined;
      const label = factLabels[fact.kind] + " " + (index + 1);
      return <div className="fact" key={fact.id}>
        {proposal && profile.version > 0 && <strong>{changes[proposal.change]}</strong>}
        {proposal && previous && <>
          <p>В профиле — {previous.value}</p>
          <label><span>Решение</span>
            <select required value={proposal.decision ?? ""} onChange={event =>
              changeFact(fact.id, { decision: event.target.value as Proposal["decision"] })}>
              <option value="">Выберите решение</option>
              <option value="keep">Оставить прежний факт</option>
              <option value="replace">Принять новый факт</option>
            </select>
          </label>
        </>}
        {fact.negative && <p>Нет опыта · {fact.requirement}</p>}
        <label>{label}
          <textarea required rows={2} maxLength={4000} value={fact.value} disabled={proposal?.decision === "keep"}
            onChange={event => changeFact(fact.id, { value: event.target.value })} />
        </label>
        {fact.kind !== "role" && roles.length > 0 && <label><span>Связанная роль</span>
          <select value={fact.roleId ?? ""} disabled={proposal?.decision === "keep"}
            onChange={event => changeFact(fact.id, { roleId: event.target.value || undefined })}>
            <option value="">Без привязки</option>
            {roles.map(role => <option key={role.id} value={role.id}>{role.value}</option>)}
          </select>
        </label>}
        <label><span>Уровень раскрытия</span>
          <select value={fact.disclosure} disabled={!!proposal && !!previous}
            onChange={event => changeFact(fact.id, { disclosure: event.target.value as Fact["disclosure"] })}>
            {levels.map(level => <option key={level}>{level}</option>)}
          </select>
        </label>
        {!proposal && <label><input type="checkbox" checked={fact.confirmed}
          onChange={event => changeFact(fact.id, { confirmed: event.target.checked })} /> Подтверждён</label>}
      </div>;
    })}
    {draft.stories.length > 0 && <h3>Профессиональные истории</h3>}
    {draft.stories.map((story, index) => {
      const affected = changedLinks(story, profile.facts, draft.facts);
      return <div key={story.id} className="fact">
        <label>История {index + 1}
          <textarea required maxLength={12000} rows={4} value={story.text}
            onChange={event => changeStory(story.id, { text: event.target.value })} />
        </label>
        <small>Связанные факты</small>
        <ul>{story.factIds.map(id => <li key={id}>{facts.get(id)?.value}</li>)}</ul>
        {affected && <label><input type="checkbox" required checked={!!story.reviewed}
          onChange={event => changeStory(story.id, { reviewed: event.target.checked })} />{" "}
          Проверил историю с учётом изменений</label>}
      </div>;
    })}
  </fieldset>;
}

interface Props {
  target: Target;
  token: string;
  model?: DeviceModel;
  onLoad: (profile: Profile) => void;
}

export function ProfileSection({ target, token, model, onLoad }: Props) {
  const id = scope(target);
  const [profile, setProfile] = useState<Profile>();
  const [draft, setDraft] = useState<Draft>();
  const [cv, setCV] = useState<{ file: File; text: string }>();
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setStatus("");
    try {
      await action();
    } catch (error) {
      setStatus(error instanceof ConnectionError ? error.message : "Не удалось выполнить операцию. Проверьте подключение.");
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setDraft(undefined);
    setCV(undefined);
    setStatus("");
  }

  function load(saved: Profile) {
    reset();
    setProfile(saved);
    onLoad(saved);
  }

  async function refresh() {
    await navigator.locks.request("cv/" + id, async () => {
      const saved = await profileRequest<Profile>(target, token, profilePath);
      load(saved);
      await storeOriginal(id, saved);
    });
  }

  useEffect(() => { void run(refresh); }, [target, token]);

  async function preview() {
    if (!cv || !profile || !model) return;
    const selected = await savedModel(target);
    if (!selected || selected.provider !== model.provider || selected.model !== model.model) {
      throw new ConnectionError("Модель изменилась. Проверьте настройки.");
    }
    const { provider, model: name, apiKey } = selected;
    if (!(await providerRequest(target, token, provider, "check")).approved) {
      throw new ConnectionError("Подтвердите передачу данных провайдеру в настройках модели.");
    }
    setStatus("Анализируем CV…");
    setDraft(await profileRequest<Preview>(target, token, previewPath,
      { version: profile.version, text: cv.text, selection: { provider, model: name } }, apiKey));
  }

  async function save() {
    if (!draft) return;
    if (!cv || !("proof" in draft)) {
      load(await profileRequest<Profile>(target, token, profilePath,
        { version: draft.version, facts: draft.facts, stories: draft.stories }));
      setStatus("Профиль сохранён");
      return;
    }
    await withDevice(target, () => navigator.locks.request("cv/" + id, async () => {
      await storeOriginal(id, { file: cv.file, cvId: draft.cvId, version: draft.version });
      const saved = await profileRequest<Profile>(target, token, approvePath, { ...draft, approved: true });
      load(saved);
      setStatus("Профиль сохранён");
      try {
        await storeOriginal(id, saved);
      } catch {
        setStatus("Профиль сохранён. Не удалось сохранить оригинал CV на устройстве.");
      }
    }));
  }

  async function download() {
    const { markdown } = await profileRequest<{ markdown: string }>(target, token, exportPath);
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([markdown], { type: "text/markdown;charset=utf-8" }));
    link.download = "experience-profile.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  return <section>
    <h2>Профиль опыта</h2>
    {profile && draft && <form onSubmit={event => { event.preventDefault(); void run(save); }}>
      {cv && <p>{profile.version ? "Проверьте изменения. Пропущенные факты и их уровни раскрытия сохранятся." :
        "Проверьте факты, истории и параллельные роли. Одобрение подтвердит весь профиль."}</p>}
      <Editor draft={draft} profile={profile} update={setDraft} busy={busy} />
      <button type="submit" disabled={busy}>{cv ? "Одобрить весь профиль" : "Сохранить профиль"}</button>
      <button type="button" disabled={busy} onClick={reset}>Отменить</button>
    </form>}
    {profile && !draft && <>
      {profile.version > 0 && <div className="profile-actions">
        <small>Версия {profile.version} · {profile.facts.length} фактов</small>
        <button type="button" disabled={busy} onClick={() => void run(async () => {
          const current = await profileRequest<Profile>(target, token, profilePath);
          setProfile(current);
          onLoad(current);
          setDraft(current);
        })}>Посмотреть и изменить профиль</button>
        <button type="button" disabled={busy} onClick={() => void run(download)}>Скачать Markdown со всеми фактами</button>
      </div>}
      <label htmlFor="cv">{profile.version ? "Заменить CV (PDF или DOCX)" : "CV (PDF или DOCX)"}</label>
      <input id="cv" type="file" accept=".pdf,.docx" disabled={busy} onChange={event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        reset();
        if (file) void run(async () => setCV({ file, text: await extract(file) }));
      }} />
      {cv && <div className="profile-actions">
        <p>{cv.file.name} · Оригинал останется на этом устройстве.</p>
        <details><summary>Извлечённый текст</summary><p>{cv.text}</p></details>
        {model ? <p>Текст CV и текущий профиль будут переданы в {providers[model.provider]}.</p> :
          <p>Выберите модель и подтвердите передачу данных.</p>}
        <button type="button" disabled={busy || !model} onClick={() => void run(preview)}>Проанализировать CV</button>
        <button type="button" disabled={busy} onClick={reset}>Отменить</button>
      </div>}
    </>}
    <output>{status}</output>
    {status && !busy && <button type="button" onClick={() => void run(refresh)}>Загрузить актуальный профиль</button>}
  </section>;
}
