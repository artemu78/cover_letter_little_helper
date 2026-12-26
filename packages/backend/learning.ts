import { randomUUID } from "node:crypto";
import { kinds, validText, type Answer, type Candidate, type Chat, type Fact, type Merge, type Profile, type Usage } from "@helper/contracts";
import { decodeReply, normalize, sameRequirement } from "./interview.ts";
import { damaging, fingerprint, isAchievement, sensitive } from "./letter.ts";
import { complete, ProviderFailure } from "./providers.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function markMerge(chat: Chat, previous: Chat, turn: Pick<Merge, "selection" | "limits">, lease: number, profile?: Profile) {
  if (!chat.letter || chat.letter.operationId === previous.letter?.operationId || !chat.answers) return;
  const fresh = chat.answers.filter(answer => answer.index > (chat.mergedThrough ?? -1));
  if (!fresh.length) return;
  chat.merges ??= [];
  chat.mergedThrough = fresh.at(-1)!.index;
  chat.merges.push({ letter: chat.letter.operationId, from: fresh[0].index, through: fresh.at(-1)!.index,
    selection: turn.selection, limits: turn.limits, lease, profileVersion: profile?.version,
    factFingerprints: profile?.facts.map(fingerprint) });
}

function simulate(text: string, answer: Answer): Fact["kind"] | undefined {
  if (answer.negative) return "skill";
  if (damaging(text) || sensitive.test(text)) return "achievement";
  if (isAchievement(text)) return "achievement";
  if (/^(?:я )?(?:работала?|использовала?|владею|знаю|умею)\s|^I (?:used|worked with|know)\s/i.test(text) ||
      normalize(text) === normalize(answer.requirement ?? "")) return "skill";
}

interface Proposal {
  answer: number;
  kind: Fact["kind"];
  value: string;
  sensitive?: boolean;
  negative?: boolean;
  existingId?: string;
  change?: "correction" | "conflict";
}

const prompt = readFileSync(join(import.meta.dirname, "learning.md"), "utf8");

type Source = Answer & { text: string };

async function proposals(batch: Merge, answers: Source[], profile: Profile, usage: (usage?: Usage) => void, key?: string) {
  if (!batch.selection) {
    return answers.flatMap(answer => {
      const kind = simulate(answer.text, answer);
      return kind ? [{ answer: answer.index, kind, value: answer.text }] : [];
    });
  }
  const input = JSON.stringify({ answers: answers.map(({ index, text }) => ({ index, text })), facts: profile.facts });
  if (!key || input.includes(key)) throw new ProviderFailure("incomplete");
  const result = await complete(batch.selection, key, [{ role: "applicant", text: input }], prompt, async event => {
    if (event.type === "usage") usage(event.usage);
  }, { limits: batch.limits });
  const data = decodeReply(result, key) as { facts: Proposal[] };
  if (!Array.isArray(data.facts) || data.facts.length > 40 || JSON.stringify(data).includes(key) ||
      data.facts.some(item => typeof item?.negative !== "boolean" || typeof item.sensitive !== "boolean")) {
    throw new ProviderFailure("incomplete");
  }
  return data.facts;
}

function candidate(source: Source, proposal: Proposal, profile: Profile): Candidate {
  const { kind, value, existingId, change } = proposal;
  const invalid = new ProviderFailure("incomplete");
  if (!kinds.includes(kind) || !validText(value, 2000) || !source.text.includes(value) ||
      (change !== undefined && (!existingId || !["correction", "conflict"].includes(change)))) throw invalid;
  const target = profile.facts.find(fact => fact.id === existingId);
  if (existingId !== undefined && (!target || target.kind !== kind)) throw invalid;
  const negative = source.negative || proposal.negative === true;
  const restricted = negative || proposal.sensitive === true || damaging(source.text) || sensitive.test(source.text);
  const fact: Fact = {
    id: randomUUID(), kind, value, confirmed: true, source: "interview",
    disclosure: restricted ? "Private" : "Public", answeredAt: source.at, requirement: source.requirement,
    negative, sensitive: restricted,
  };
  const correction = /(?:исправ|уточн|ошибся|ошиблась|на самом деле|correct(?:ion|ing)?|actually|I meant|instead of)/i.test(source.text);
  return { answer: source.index, fact, target, conflict: !!target && (change !== "correction" || !correction) };
}

export async function extract(chat: Chat, batch: Merge, profile: Profile, usage: (usage?: Usage) => void, key?: string) {
  const answers = chat.answers!.filter(item => item.index >= batch.from && item.index <= batch.through)
    .map(item => ({ ...item, text: chat.messages[item.index].text.trim() }));
  const items = await proposals(batch, answers, profile, usage, key);
  const candidates = items.map(item => {
    const source = answers.find(answer => answer.index === item?.answer);
    if (!source || (source.negative && item.value !== source.text)) throw new ProviderFailure("incomplete");
    if (item.value !== source.text && /(^|\s)(?:не|нет|без|no|not|never|without|maybe|возможно|наверное)(\s|$)/i.test(source.text)) {
      throw new ProviderFailure("incomplete");
    }
    return candidate(source, item, profile);
  });
  for (const source of answers) {
    if (source.negative && !candidates.some(item => item.answer === source.index)) {
      candidates.push(candidate(source, { answer: source.index, kind: "skill", value: source.text }, profile));
    }
  }
  const changed = batch.profileVersion !== undefined && batch.profileVersion !== profile.version;
  for (const item of candidates) {
    if (item.target && changed && !batch.factFingerprints?.includes(fingerprint(item.target))) item.conflict = true;
    if (item.target && candidates.some(other => other.target?.id === item.target?.id && !sameFact(item.fact, other.fact))) {
      item.conflict = true;
    }
  }
  return candidates;
}

function sameFact(old: Fact, fact: Fact) {
  return old.kind === fact.kind && normalize(old.value) === normalize(fact.value) &&
    !!old.negative === !!fact.negative && (!fact.negative || sameRequirement(old.requirement, fact.requirement));
}

function match(facts: Fact[], item: Candidate) {
  const { fact, target } = item;
  const same = facts.find(old => old.roleId === target?.roleId && sameFact(old, fact));
  if (same) return same;
  if (target) return facts.find(old => old.id === target.id);
  if (!fact.requirement) return;
  return facts.find(old => (old.negative || fact.negative || (old.kind === fact.kind && fact.kind === "skill")) &&
    sameRequirement(old.requirement ?? old.value, fact.requirement));
}

function applyCandidate(chat: Chat, profile: Profile, item: Candidate) {
  const { fact, target } = item;
  const old = match(profile.facts, item);
  const same = !!old && sameFact(old, fact);
  const conflict = !!old && !same && (!target || JSON.stringify(old) !== JSON.stringify(target) || item.conflict);
  const linked = !!old && !same && profile.stories.some(story => story.factIds.includes(old.id));
  const reconfirm = same && fact.negative && (old.answeredAt ?? 0) < fact.answeredAt!;
  if (conflict || linked || (fact.sensitive && !item.approved && (!same || reconfirm))) {
    chat.reviews ??= [];
    chat.reviews.push({ ...item, target: old, conflict: conflict || linked, linked });
    return false;
  }
  const id = old?.id ?? fact.id;
  chat.links ??= [];
  chat.links.push({ answer: item.answer, factId: id, value: fact.value });
  if (same && !reconfirm) return false;
  const next = { ...fact, id, roleId: old?.roleId, disclosure: fact.sensitive ? fact.disclosure : old?.disclosure ?? fact.disclosure };
  if (old) profile.facts[profile.facts.indexOf(old)] = next;
  else profile.facts.push(next);
  return true;
}

export function merge(chat: Chat, profile: Profile, candidates: Candidate[]) {
  const updated = { ...profile, facts: [...profile.facts], version: profile.version + 1 };
  let changed = false;
  for (const item of candidates) {
    if (applyCandidate(chat, updated, item)) changed = true;
  }
  if (changed) return updated;
}
