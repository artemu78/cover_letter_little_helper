import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { kinds, validId, validText, type Fact, type Profile, type Proposal, type Selection, type Story } from "@helper/contracts";
import { complete } from "./providers.ts";

const prompt = readFileSync(join(import.meta.dirname, "cv.md"), "utf8");

interface Candidate extends Pick<Fact, "id" | "kind" | "value" | "roleId"> {
  existingId?: string;
  change?: "change" | "contradiction";
}

function match(candidate: Candidate, profile: Profile) {
  const existing = profile.facts.find(fact => fact.id === candidate.existingId);
  if (candidate.existingId && (!existing || existing.kind !== candidate.kind ||
      !["change", "contradiction"].includes(candidate.change!))) throw new Error("Invalid match");
  return existing ?? profile.facts.find(fact =>
    fact.kind === candidate.kind && fact.value.trim().toLowerCase() === candidate.value.trim().toLowerCase() &&
    fact.roleId === candidate.roleId);
}

function proposals(candidates: Candidate[], profile: Profile) {
  const ids = new Map<string, string>();
  const targets = new Set<string>();
  const facts: Proposal[] = [];
  const ordered = [...candidates.filter(fact => fact.kind === "role"), ...candidates.filter(fact => fact.kind !== "role")];
  for (const candidate of ordered) {
    const { id, kind, value } = candidate;
    if (!validId(id) || ids.has(id) || !kinds.includes(kind) || !validText(value, 4000)) {
      throw new Error("Invalid fact");
    }
    const roleId = candidate.roleId === undefined ? undefined : ids.get(candidate.roleId);
    if (candidate.roleId !== undefined && (!roleId || kind === "role" ||
        facts.find(item => item.id === roleId)?.kind !== "role")) throw new Error("Invalid role");
    const existing = match({ ...candidate, roleId }, profile);
    const target = existing?.id ?? randomUUID();
    if (targets.has(target)) throw new Error("Duplicate match");
    targets.add(target);
    ids.set(id, target);
    facts.push({
      id: target, kind, value, roleId, source: existing?.source ?? "cv", confirmed: false,
      original: { value, roleId },
      disclosure: existing?.disclosure ?? "Private",
      change: existing ? candidate.change ?? "change" : "addition",
    });
  }
  return { ids, facts: facts.filter(fact => {
    const previous = profile.facts.find(item => item.id === fact.id);
    return !previous || previous.value !== fact.value || previous.roleId !== fact.roleId;
  }) };
}

export async function analyze(profile: Profile, text: string, selection: Selection, key: string) {
  const input = JSON.stringify({ cv: text, facts: profile.facts, stories: profile.stories });
  const result = await complete(selection, key, [{ role: "applicant", text: input }], prompt, async () => {}, { cvAnalysis: true });
  const json = result.trim().replace(/^\x60\x60\x60(?:json)?\s*/i, "");
  const data = JSON.parse(json.endsWith("```") ? json.slice(0, -3) : json);
  if (JSON.stringify(data).includes(key)) throw new Error("Invalid CV");
  if (!Array.isArray(data.facts) || !data.facts.length || !Array.isArray(data.stories)) throw new Error("Invalid CV");
  const { facts, ids } = proposals(data.facts, profile);
  const stories: Story[] = data.stories.map(({ text, factIds }: Story) => {
    if (!validText(text, 12000) || !Array.isArray(factIds) || !factIds.length ||
        new Set(factIds).size !== factIds.length || !factIds.every(id => ids.has(id))) {
      throw new Error("Invalid story");
    }
    return { id: randomUUID(), text, factIds: factIds.map(id => ids.get(id)!) };
  });
  const affected = profile.stories.filter(story => story.factIds.some(id => facts.some(fact => fact.id === id)));
  return { cvId: randomUUID(), version: profile.version, text, facts, stories: [...affected, ...stories] };
}
