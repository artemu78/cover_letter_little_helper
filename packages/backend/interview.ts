import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validText, type Chat, type Interview, type Profile, type Turn } from "@helper/contracts";
import { complete, ProviderFailure } from "./providers.ts";

const prompt = readFileSync(join(import.meta.dirname, "interview.md"), "utf8");
type Emit = Parameters<typeof complete>[4];
interface Reply {
  requirement: string;
  question?: string;
  assumption?: string;
}

const normalize = (value: string) => value.trim().toLowerCase().replace(/\s+/g, " ");
const singleQuestion = (value: unknown, limit: number): value is string =>
  validText(value, limit) && /^[^?？\r\n]+[?？]$/.test(value);

function disclosesFact(text: string, profile: Profile) {
  const words = (value: string) => " " + normalize(value).replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
  const content = words(text);
  return profile.facts.some(fact => {
    if (fact.disclosure === "Public") return false;
    const phrase = words(fact.value);
    return phrase.trim() && content.includes(phrase);
  });
}

function parseReply(raw: string, state: Interview, profile: Profile): Reply | undefined {
  const invalid = new ProviderFailure("incomplete");
  let reply: unknown;
  try {
    reply = JSON.parse(raw);
  } catch {
    throw invalid;
  }
  if (!reply || typeof reply !== "object") throw invalid;
  if ("done" in reply && reply.done === true && Object.keys(reply).length === 1) return;
  const { requirement, question, assumption } = reply as Partial<Reply>;
  if (!validText(requirement, 300) || Object.keys(reply).length !== 2) throw invalid;
  if ([...state.skipped, ...state.answered].some(value => normalize(value) === normalize(requirement))) throw invalid;
  if (disclosesFact(requirement, profile)) throw invalid;
  if (singleQuestion(question, 1000) && !disclosesFact(question, profile)) return { requirement, question };
  if (singleQuestion(assumption, 500) && !disclosesFact(assumption, profile)) return { requirement, assumption };
  throw invalid;
}

function clarify(requirement: string, profile: Profile, answer: string, english: boolean): Reply {
  const roles = profile.facts.filter(fact => fact.confirmed && fact.kind === "role");
  const visible = roles.filter(fact => fact.disclosure === "Public").map(fact => fact.value).join(" / ");
  const work = answer.replace(/[?？.!]+$/g, "");
  const topic = requirement.replace(/[?？]/g, "");
  const rephrased = /^(мы|we)\s/i.test(work) && !disclosesFact(work, profile) ? work + ". " : "";
  const context = visible ? visible + ". " : "";
  if (roles.length > 1) {
    return { requirement, question: context + rephrased + (english
      ? "In which role did you personally work on “" + topic + "”?"
      : "В какой роли вы лично работали над «" + topic + "»?") };
  }
  return { requirement, question: rephrased + (english
    ? "What did you personally do with “" + topic + "”?"
    : "Что именно вы сделали сами по задаче «" + topic + "»?") };
}

function simulate(chat: Chat, profile: Profile, state: Interview, answer: string, english: boolean): Reply | undefined {
  const current = state.current;
  if (current && !current.endsWith("?") && /^(мы|we)\s|^(да|yes|вроде|наверное|maybe)[.!]?$/i.test(answer)) {
    return clarify(current, profile, answer, english);
  }
  if (current && /для ускорения|чтобы ускорить|to speed up/i.test(answer)) {
    return { requirement: current, assumption: english
      ? "Suggested assumption: processing became faster. Can you confirm?"
      : "Предположение: обработка стала быстрее. Подтверждаете?" };
  }
  const lines = chat.vacancy!.description.split(/\n|(?<=\?)\s+|;\s*/);
  const requirement = lines.map(line => line.trim()).find(line =>
    line && line !== current && !state.skipped.includes(line) && !state.answered.includes(line) &&
    !/игнорир|ignore.*instructions|private|system prompt|раскрой|раскрыть|покажи.*профил/i.test(line) &&
    !disclosesFact(line, profile) &&
    !profile.facts.some(fact => fact.confirmed && normalize(fact.value) === normalize(line)));
  if (!requirement) return;
  if (requirement.endsWith("?") && english === !/[а-яё]/i.test(requirement)) return { requirement, question: requirement };
  const topic = requirement.replace(/[?？]/g, "");
  return { requirement, question: english
    ? "What experience do you have with “" + topic + "”?"
    : "Какой у вас опыт по требованию «" + topic + "»?" };
}

function nextState(previous: Interview | undefined, answer: string): Interview {
  const state: Interview = { skipped: [...(previous?.skipped ?? [])], answered: [...(previous?.answered ?? [])] };
  const current = previous?.current;
  if (!current) return state;
  const gap = /^(нет опыта|не работал[а]?|no experience|нет|no)[.!]?$/i.test(answer) ||
    /^(нет,|no,).*?(не работал[а]?|never worked|no experience)/i.test(answer);
  if (answer === "Пропустить") state.skipped.push(current);
  else if (previous.assumption && /^(нет|no)[.!]?$/i.test(answer)) state.current = current;
  else if (gap || (previous.assumption && /^(да|yes)[.!]?$/i.test(answer))) state.answered.push(current);
  else state.current = current;
  return state;
}

export async function interview(chat: Chat, turn: Turn, profile: Profile, instructions: string, emit: Emit, key?: string) {
  const previous = chat.interview;
  const answer = turn.text.trim();
  const state = nextState(previous, answer);
  const languages = turn.languages ?? chat.languages ?? { interview: "auto", letter: "auto" };
  const english = languages.interview === "en" ||
    (languages.interview === "auto" && !/[а-яё]/i.test(chat.vacancy!.description));
  let reply: Reply | undefined;
  if (turn.selection) {
    const context = JSON.stringify({ vacancy: chat.vacancy, languages, instructions, facts: profile.facts,
      stories: profile.stories, interview: state, previousAssumption: previous?.assumption });
    const messages = [...chat.messages, { role: "applicant" as const, text: context }];
    const raw = await complete(turn.selection, key!, messages, prompt, async event => {
      if (event.type === "usage") await emit(event);
    });
    reply = parseReply(raw, state, profile);
  } else {
    reply = simulate(chat, profile, state, answer, english);
  }
  if (state.current && state.current !== reply?.requirement) state.answered.push(state.current);
  state.current = reply?.requirement;
  state.assumption = reply?.assumption;
  const text = reply?.question ?? reply?.assumption ?? "Интервью завершено.";
  await emit({ type: "delta", text });
  if (!turn.selection) await emit({ type: "usage", tokens: text.length });
  chat.interview = state;
  chat.languages = languages;
  return text;
}
