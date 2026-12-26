import type { Limits, Selection, Usage } from "./providers.ts";
import type { Fact } from "./profile.ts";

export interface Answer {
  question?: string;
  index: number;
  at: number;
  requirement?: string;
  negative?: boolean;
}

export interface Candidate {
  answer: number;
  fact: Fact;
  target?: Fact;
  conflict?: boolean;
  linked?: boolean;
  approved?: boolean;
}

export interface Merge {
  profileVersion?: number;
  factFingerprints?: string[];
  limits?: Limits;
  notice?: string;
  letter: string;
  from: number;
  through: number;
  selection?: Selection;
  lease?: number;
  candidates?: Candidate[];
}

export interface LearningDecision {
  limits?: Limits;
  expectedRevision: number;
  action: "retry" | "save" | "replace" | "decline";
  id: string;
  selection?: Selection;
}

export const languages = { auto: "Язык вакансии", ru: "Русский", en: "English", de: "Deutsch",
  fr: "Français", es: "Español", it: "Italiano", pt: "Português", zh: "中文", ja: "日本語" };
export type Language = keyof typeof languages;
export const simulatorLanguages = { auto: languages.auto, ru: languages.ru, en: languages.en };
export interface LanguageChoices {
  interview: Language;
  letter: Language;
}

export function supportsSimulation(choices: LanguageChoices, vacancy: boolean) {
  return Object.hasOwn(simulatorLanguages, choices.interview) &&
    (!vacancy || Object.hasOwn(simulatorLanguages, choices.letter));
}

export interface Interview {
  skipped: string[];
  answered: string[];
  current?: string;
  assumption?: string;
  evidence?: string[];
  confirmedOutcomes?: string[];
}

export interface Turn {
  limits?: Limits;
  languages?: LanguageChoices;
  selection?: Selection;
  operationId: string;
  expectedRevision: number;
  action: "answer" | "retry";
  decision?: Decision;
  text: string;
  retryOf?: string;
}

export interface Message {
  role: "applicant" | "assistant";
  text: string;
}

export const sites = ["hh.ru", "linkedin.com", "zarplata.ru"] as const;
export type Site = typeof sites[number];
export const validVacancyId = (id: unknown): id is string => typeof id === "string" && /^\d{1,32}$/.test(id);

export type VacancyIdentity = { site: Site; vacancyId: string } | { site?: never; vacancyId?: never };

export type Vacancy = VacancyIdentity & {
  title: string;
  employer: string;
  description: string;
};

export type ChatSummary = Omit<Vacancy, "description"> & { id: string; expires: number };

export function isVacancy(input: unknown): input is Vacancy {
  if (!input || typeof input !== "object") return false;
  const { title, employer, description, site, vacancyId } = input as Vacancy;
  const fields = [title, employer, description];
  if (!fields.every(value => typeof value === "string" && value.trim() && !/[a-f0-9]{96}/i.test(value))) return false;
  if (title.length > 300 || employer.length > 300 || description.length > 30000) return false;
  if (Object.keys(input).some(key => !["title", "employer", "description", "site", "vacancyId"].includes(key))) return false;
  return site === undefined ? vacancyId === undefined :
    sites.includes(site) && validVacancyId(vacancyId);
}

export const generateNow = "Сгенерировать сейчас";
export const letterLimit = 4000;

export const decisions = {
  conflict: { personal: "Личные инструкции", employer: "Указания работодателя" },
  ask: { approve: "Разрешить для этой вакансии", decline: "Пропустить факт" },
} as const;
export type Decision = keyof typeof decisions.conflict | keyof typeof decisions.ask;

export interface Chat {
  answers?: Answer[];
  mergedThrough?: number;
  merges?: Merge[];
  reviews?: Candidate[];
  declined?: number[];
  links?: { answer: number; factId: string; value: string }[];
  decision?: { kind: "conflict" | "question" } | { kind: "ask"; fingerprint: string };
  choice?: "personal" | "employer";
  conflictVersion?: number;
  permissions?: { fingerprint: string; approved: boolean }[];
  revisionRequest?: string;
  early?: boolean;
  letter?: { text: string; operationId: string };
  letterIndices?: number[];
  warning?: string;
  interview?: Interview;
  languages?: LanguageChoices;
  vacancy?: Vacancy;
  latest?: string;
  usage?: Usage & { incomplete: (keyof Usage)[] };
  revision: number;
  messages: Message[];
  calls: number;
  expires: number;
  active?: string;
}

export interface Event {
  chatId: string;
  operationId: string;
  sequence: number;
  type: "progress" | "delta" | "usage" | "done" | "error";
  text?: string;
  notice?: string;
  tokens?: number;
  usage?: Usage;
  failure?: "invalidKey" | "provider" | "context" | "incomplete";
  uncertain?: boolean;
}

export interface Status extends Chat {
  attempt: string;
  events: Event[];
  turn: Turn;
}

export const chatCollection = "/v1/chats";
export const chatsPath = chatCollection + "/";
export const chatDetail = /^\/v1\/chats\/([a-zA-Z0-9_-]{1,64})$/;
export const letterRoute = /^\/v1\/chats\/([a-zA-Z0-9_-]{1,64})\/letter$/;
export const decisionRoute = /^\/v1\/chats\/([a-zA-Z0-9_-]{1,64})\/decisions$/;
export const chatRoute = /^\/v1\/chats\/([a-zA-Z0-9_-]{1,64})\/(turns|operations\/([a-zA-Z0-9_-]{1,64}))$/;
export const operationPath = (chatId: string, operationId: string) =>
  chatsPath + chatId + "/operations/" + operationId;
