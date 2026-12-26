import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  generateNow, letterLimit, validText, type Chat, type Fact, type Profile, type Turn, type Preferences,
} from "@helper/contracts";
import { decodeReply, disclosesFact, interview, negative } from "./interview.ts";
import { completeChat } from "./context.ts";
import { ProviderFailure, complete, providerTimeout } from "./providers.ts";

const prompt = readFileSync(join(import.meta.dirname, "letter.md"), "utf8");
type Emit = Parameters<typeof complete>[4];
export const damaging = (text: string) =>
  /не работал|нет опыта|не умею|увол|провал|ошибк|потерял|не справ|конфликт|не удалось|не смог|не знаю|не имеет опыта/i.test(text) ||
  /failed|fired|laid off|layoff|made redundant|lost|no experience|never worked|mistake|incompetent|cannot|can't|didn't/i.test(text);
export const sensitive = /паспорт|снилс|инн\b|банковск|номер карты|диагноз|здоровь|семейн|возраст|passport|social security|bank account|medical|marital status|date of birth/i;
export const fingerprint = (fact: Fact) => createHash("sha256").update(JSON.stringify(fact)).digest("hex");

function applyDecision(chat: Chat, turn: Turn, version: number) {
  const { text } = turn;
  const decision = chat.decision;
  delete chat.decision;
  if (chat.conflictVersion !== version) {
    delete chat.choice;
    delete chat.conflictVersion;
  }
  if (text.trim() === generateNow) {
    chat.early = true;
    delete chat.revisionRequest;
  } else if (decision?.kind === "conflict") {
    if (chat.conflictVersion === version) chat.choice = turn.decision === "personal" ? "personal" : "employer";
  } else if (decision?.kind === "ask") {
    chat.permissions ??= [];
    chat.permissions.push({ fingerprint: decision.fingerprint, approved: turn.decision === "approve" });
  } else if (decision?.kind === "question") {
    chat.interview!.evidence ??= [];
    chat.interview!.evidence.push(text);
  } else {
    chat.early = false;
    chat.revisionRequest = chat.letter && text;
  }
}

function names(value: string) {
  const tokens = value.match(/[\p{L}\d-]+/gu) ?? [];
  return tokens.filter((word, index) => {
    if (tokens.length === 1) return true;
    if (!/^\p{Lu}/u.test(word)) return false;
    return index > 0 || !/(?:ed|ил[аи]?|ал[аи]?|ял[аи]?)$/i.test(word);
  }).map(word => word.toLowerCase());
}

function topics(value: string) {
  const words = value.toLowerCase().match(/[\p{L}\d-]+/gu) ?? [];
  return words.filter(word => word.length >= 5 &&
    !/^(?:worked|built|created|developed|implemented|project|experience|reports|работала?|проект|создала?|разработала?)$/.test(word));
}

function variants(name: string) {
  if (!/^[а-яё]{3,}$/i.test(name)) return [name];
  const stem = name.replace(/[аяь]$/i, "");
  const endings = ["а", "я", "у", "ю", "е", "ы", "и", "ом", "ем", "ой", "ей", "ою", "ею", "ью"];
  return [name, ...endings.map(ending => stem + ending)];
}

function evidence(chat: Chat, profile: Profile) {
  const eligible = profile.facts.filter(fact => fact.confirmed && !fact.negative && !damaging(fact.value) && !sensitive.test(fact.value));
  const asked = eligible.filter(fact => fact.disclosure === "Ask first");
  const permission = (fact: Fact) => chat.permissions?.find(item => item.fingerprint === fingerprint(fact));
  const permitted = eligible.filter(fact => fact.disclosure === "Public" ||
    (fact.disclosure === "Ask first" && permission(fact)?.approved));
  const ids = new Set(permitted.map(fact => fact.id));
  const blockedStories = profile.stories.filter(story => !story.factIds.every(id => ids.has(id)));
  const blockedText = blockedStories.map(story => story.text.trim().toLowerCase());
  const publicNames = new Set(permitted.flatMap(fact => names(fact.value)));
  const hidden = profile.facts.filter(fact => !ids.has(fact.id));
  const blockedAnswers = new Set(chat.declined);
  for (const review of chat.reviews ?? []) blockedAnswers.add(review.answer);
  for (const batch of chat.merges ?? []) {
    for (const answer of chat.answers ?? []) {
      if (answer.index >= batch.from && answer.index <= batch.through) blockedAnswers.add(answer.index);
    }
  }
  for (const link of chat.links ?? []) {
    if (!permitted.some(fact => fact.id === link.factId && fact.value === link.value)) blockedAnswers.add(link.answer);
  }
  const restricted = [...hidden.map(fact => fact.value), ...blockedStories.map(story => story.text)];
  for (const index of blockedAnswers) {
    const text = chat.messages[index].text.trim();
    restricted.push(text);
    blockedText.push(text.toLowerCase());
  }
  const restrictedNames = new Set(restricted.flatMap(names).filter(name => !publicNames.has(name)).flatMap(variants));
  const publicTopics = new Set(permitted.flatMap(fact => topics(fact.value)));
  const restrictedTopics = new Set(restricted.flatMap(topics).filter(word => !publicTopics.has(word)));
  const safe = (text: string) => !damaging(text) && !negative(text) && !disclosesFact(text, profile, ids) &&
    !blockedText.some(value => text.toLowerCase().includes(value)) &&
    !topics(text).some(word => restrictedTopics.has(word)) &&
    !text.toLowerCase().split(/[^\p{L}\d-]+/u).some(word => restrictedNames.has(word));
  const usable = (text: string) => safe(text) && !sensitive.test(text);
  const stories = profile.stories.filter(story => story.factIds.every(id => ids.has(id)) && usable(story.text));
  const answers = chat.interview?.evidence?.filter(usable) ?? [];
  const confirmedOutcomes = chat.interview?.confirmedOutcomes?.filter(usable) ?? [];
  const available = asked.filter(fact => !permission(fact));
  return { permitted, stories, answers, confirmedOutcomes, available, safe, usable };
}

type Evidence = ReturnType<typeof evidence>;
interface Reply {
  letter?: string;
  warning?: string;
  conflict?: string;
  question?: string;
  ask?: string;
}

function groundedClaims(text: string, data: Evidence, title: string) {
  const numbers = (value: string) => value.match(/\d+(?:[.,]\d+)?\s*%?/g)?.map(item => item.replace(/\s/g, "")) ?? [];
  const sources = [title, ...data.answers, ...data.permitted.map(fact => fact.value), ...data.stories.map(story => story.text)];
  const speed = (value: string) =>
    /(?:became|got|were|ran|loaded|worked) faster|made [^\n.]{1,60} faster/i.test(value) ||
    /ускорил[аоись]*|стал[аои]? быстрее|сократил[аоись]* время/i.test(value);
  const confirmedSpeed = data.confirmedOutcomes.some(value => /faster|быстрее|ускор|сократил.*время/i.test(value));
  if (speed(text) && !confirmedSpeed && !sources.some(speed)) return false;
  sources.push(...data.confirmedOutcomes);
  const supported = new Set(sources.flatMap(numbers));
  return numbers(text).every(number => supported.has(number));
}

function simulate(chat: Chat, data: Evidence, instructions: string): Reply {
  const { title, description } = chat.vacancy!;
  const language = chat.languages!.letter;
  const english = language === "en" || (language === "auto" && !/[а-яё]/i.test(description));
  const requested = (text: string) => {
    if (/на английском|in english/i.test(text)) return "en";
    if (/на русском|in russian/i.test(text)) return "ru";
  };
  const employer = requested(description);
  const personal = requested(instructions);
  if (employer && personal && employer !== personal && !chat.choice) {
    return { conflict: "Работодатель просит письмо на другом языке. Чьи указания использовать?" };
  }
  const preference = chat.choice === "personal" ? personal : employer;
  const useEnglish = preference && (chat.choice || language === "auto") ? preference === "en" : english;
  const introduction = useEnglish ? "I’m applying for the " + title + " position." : "Откликаюсь на вакансию «" + title + "».";
  const work = simulatedExperience(data, description, useEnglish);
  if (work && /без вступления|remove the introduction/i.test(chat.revisionRequest ?? "")) return { letter: work };
  return { letter: [introduction, work].filter(Boolean).join(" ") };
}

export const isAchievement = (answer: string) =>
  /^(?:я )?(?:разработал|написал|оптимизировал|внедрил|создал|настроил|автоматизировал|сократил|запустил|реализовал|провёл)\s/i.test(answer) ||
  /^I (?:built|implemented|optimized|created|automated|reduced|launched|developed|wrote)\s/i.test(answer);

function simulatedExperience(data: Evidence, description: string, useEnglish: boolean) {
  const achievement = data.permitted.find(fact => fact.kind === "achievement" &&
    fact.value.split(/\s+/).some(word => word.length > 2 && description.toLowerCase().includes(word.toLowerCase())));
  const role = data.permitted.find(fact => fact.kind === "role")?.value;
  const experience = data.answers.find(isAchievement);
  let work = achievement?.value;
  if (work && useEnglish === /[а-яё]/i.test(work)) work = undefined;
  if (experience && useEnglish === !/[а-яё]/i.test(experience)) {
    work = experience;
  } else if (experience && /оптимизировал запросы для ускорения отчётов/i.test(experience)) {
    work = "I optimized queries to speed up reporting.";
  } else if (experience && /optimized queries to speed up reports/i.test(experience)) {
    work = "Оптимизировал запросы для ускорения отчётов.";
  } else if (!work && role === "Разработчик" && useEnglish) {
    work = "I work as a developer.";
  } else if (!work && role && !useEnglish) {
    work = "Моя специализация — " + role + ".";
  }
  return work;
}

async function draft(chat: Chat, profile: Profile, data: Evidence, instructions: string, turn: Turn, emit: Emit, key?: string) {
  if (!turn.selection) return simulate(chat, data, instructions);
  const context = {
    vacancy: chat.vacancy, language: chat.languages!.letter, interviewLanguage: chat.languages!.interview,
    instructions, choice: chat.choice, early: chat.early, profile: profile.facts,
    profileStories: profile.stories,
    clarifications: chat.answers?.filter(answer => answer.question).map(answer => ({
      question: answer.question, answer: chat.messages[answer.index].text,
    })).filter(item => data.usable(item.answer) && data.usable(item.question!)),
    permitted: data.permitted, stories: data.stories, answers: data.answers, confirmedOutcomes: data.confirmedOutcomes,
    askFirst: data.available.map(fact => fact.id),
    revision: chat.revisionRequest, previous: chat.letter && data.usable(chat.letter.text) ? chat.letter.text : undefined,
  };
  // Recheck earlier versions against today's permissions. The current request and
  // previous letter already have dedicated fields in the structured prompt.
  const history = chat.letter ? chat.messages.slice(0, -2).map(message =>
    data.usable(message.text) ? message : { ...message, text: "[Скрыто]" }) : [];
  const raw = await completeChat(turn, key!, prompt, emit, chat, context, history);
  return decodeReply(raw, key!) as Reply;
}

function accept(chat: Chat, reply: Reply, data: Evidence, operationId: string) {
  const invalid = new ProviderFailure("incomplete");
  const { letter, conflict, question, ask, warning } = reply;
  if (Object.keys(reply).length !== 1 + Number(warning !== undefined)) throw invalid;
  if (Object.keys(reply).some(name => !["letter", "conflict", "question", "ask", "warning"].includes(name))) throw invalid;
  if (warning !== undefined) {
    if (!validText(warning, 500) || !data.safe(warning)) throw invalid;
    chat.warning = warning;
  }
  if (validText(conflict, 500) && !chat.choice && data.safe(conflict)) {
    chat.decision = { kind: "conflict" };
    return conflict;
  }
  if (validText(question, 1000) && !chat.early && data.usable(question) && /[?？]$/.test(question)) {
    chat.decision = { kind: "question" };
    return question;
  }
  const fact = data.available.find(item => item.id === ask);
  if (fact && !chat.early) {
    chat.decision = { kind: "ask", fingerprint: fingerprint(fact) };
    return "Включить в письмо этот факт? «" + fact.value + "»";
  }
  if (!validText(letter, letterLimit) || !data.usable(letter) || /<[^<>]*>/.test(letter) ||
    !groundedClaims(letter, data, chat.vacancy!.title)) throw invalid;
  chat.letterIndices ??= [];
  chat.letterIndices.push(chat.messages.length);
  chat.letter = { text: letter.trim(), operationId };
  delete chat.revisionRequest;
  delete chat.early;
  return chat.letter.text;
}

export async function respond(chat: Chat, turn: Turn, profile: Profile, preferences: Preferences, emit: Emit,
  timing: { lease: number; answeredAt: number }, key?: string) {
  const { lease, answeredAt } = timing;
  const { instructions, version } = preferences;
  chat.languages = turn.languages ?? chat.languages ?? { interview: "auto", letter: "auto" };
  chat.interview ??= { skipped: [], answered: [] };
  if (!chat.decision && !chat.letter && turn.text.trim() !== generateNow) {
    const result = await interview(chat, turn, profile, instructions, emit, answeredAt, key);
    chat.interview = result.state;
    if (result.text) return result.text;
  }
  if (chat.decision?.kind === "question" && turn.text.trim() !== generateNow) {
    chat.answers ??= [];
    chat.answers.push({ index: chat.messages.length - 1, at: answeredAt, negative: negative(turn.text.trim()),
      question: chat.messages.at(-2)?.text });
  }
  applyDecision(chat, turn, version);
  delete chat.interview.current;
  delete chat.interview.assumption;
  if (sensitive.test(chat.vacancy!.description)) {
    chat.warning = "Работодатель запрашивает чувствительные данные. Проверьте запрос перед отправкой.";
  }
  const data = evidence(chat, profile);
  if (turn.selection && Date.now() + providerTimeout + 1000 > lease) throw new ProviderFailure("incomplete");
  const reply = await draft(chat, profile, data, instructions, turn, emit, key);
  const text = accept(chat, reply, data, turn.operationId);
  if (chat.decision?.kind === "conflict") chat.conflictVersion = version;
  // Validate the entire reply before any text becomes visible or enters the operation log.
  for (const part of text.match(/.{1,120}/gsu)!) await emit({ type: "delta", text: part });
  if (!turn.selection) await emit({ type: "usage", tokens: text.length });
  return text;
}
