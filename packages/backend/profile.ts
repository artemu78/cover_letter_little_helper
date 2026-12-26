import { readProfile, writeProfile } from "./profile-store.ts";
import { createHmac, timingSafeEqual } from "node:crypto";
import {
  previewPath, profilePath, approvePath, isProviderKey, isSelection, validText, validId,
  kinds, levels, exportPath, changedLinks, factLabels, type Fact, type Profile, type Preview, type Story,
} from "@helper/contracts";
import { hasConsent } from "./consent.ts";
import { previewKey, type authorize } from "./devices.ts";
import { analyze } from "./analysis.ts";
import { ProviderFailure } from "./providers.ts";

type Session = NonNullable<Awaited<ReturnType<typeof authorize>>>;
const invalid = { status: 400, data: { error: "invalid" } };
const conflict = { status: 409, data: { error: "conflict" } };

// Keep unapproved CVs out of DynamoDB. Bind the review to this device and its original base,
// while leaving the values, disclosures on new facts and story wording editable.
function proof(session: Session, key: string, draft: Omit<Preview, "proof">) {
  const { version, text, facts, stories } = draft;
  const scope = [
    session.deploymentId, version, draft.cvId, text,
    facts.map(fact => [fact.id, fact.kind, fact.change, fact.original]),
    stories.map(story => [story.id, story.factIds]),
  ];
  return createHmac("sha256", key)
    .update(JSON.stringify(scope)).digest();
}

function reviewed(session: Session, draft: Preview) {
  if (!session.reviewKey || !Array.isArray(draft.facts) || !Array.isArray(draft.stories) ||
      !draft.facts.every(Boolean) || !draft.stories.every(Boolean) ||
      typeof draft.proof !== "string" || !/^[a-f0-9]{64}$/.test(draft.proof)) return false;
  return timingSafeEqual(proof(session, session.reviewKey, draft), Buffer.from(draft.proof, "hex"));
}

function validProfile(profile: Profile) {
  const ids = new Set(profile.facts.map(fact => fact.id));
  const roles = new Set(profile.facts.filter(fact => fact.kind === "role").map(fact => fact.id));
  return ids.size === profile.facts.length && ids.size > 0 &&
    profile.facts.every(fact => validId(fact.id) && kinds.includes(fact.kind) &&
      validText(fact.value, 4000) && levels.includes(fact.disclosure) &&
      (fact.roleId === undefined || (fact.kind !== "role" && roles.has(fact.roleId)))) &&
    new Set(profile.stories.map(story => story.id)).size === profile.stories.length &&
    profile.stories.every(story => validId(story.id) && validText(story.text, 12000) &&
      Array.isArray(story.factIds) && story.factIds.length > 0 &&
      new Set(story.factIds).size === story.factIds.length && story.factIds.every(id => ids.has(id)));
}

function mergeFacts(profile: Profile, draft: Preview) {
  const facts = new Map(profile.facts.map(fact => [fact.id, fact]));
  const seen = new Set<string>();
  for (const proposal of draft.facts) {
    if (!proposal || seen.has(proposal.id)) return;
    seen.add(proposal.id);
    const previous = facts.get(proposal.id);
    if (previous) {
      if (previous.kind !== proposal.kind || !["change", "contradiction"].includes(proposal.change)) return;
      if (proposal.decision === "keep") continue;
      if (proposal.decision !== "replace") return;
    } else if (proposal.change !== "addition") return;
    const { id, kind, value, roleId, disclosure } = proposal;
    const fact: Fact = {
      id, kind, value, roleId, disclosure: previous?.disclosure ?? disclosure,
      source: previous?.source ?? "cv", confirmed: true, answeredAt: previous?.answeredAt,
    };
    facts.set(id, fact);
  }
  return [...facts.values()];
}

function merge(profile: Profile, draft: Preview): Profile | undefined {
  if (!validText(draft.text, 100000)) return;
  const facts = mergeFacts(profile, draft);
  if (!facts) return;
  if (draft.stories.some(story => changedLinks(story, profile.facts, draft.facts) && story.reviewed !== true)) return;
  const stories = updateStories(profile, facts, draft.stories);
  if (!stories) return;
  return { cvId: draft.cvId, version: profile.version + 1, cvVersion: profile.cvVersion + 1,
    text: draft.text, facts, stories };
}

function updateStories(profile: Profile, facts: Fact[], edits: Story[]) {
  const stories = new Map(profile.stories.map(story => [story.id, story]));
  const seen = new Set<string>();
  for (const edit of edits) {
    if (!edit || !Array.isArray(edit.factIds) || seen.has(edit.id)) return;
    seen.add(edit.id);
    const previous = stories.get(edit.id);
    if (previous && changedLinks(previous, profile.facts, facts) && edit.reviewed !== true) return;
    stories.set(edit.id, { id: edit.id, text: edit.text, factIds: edit.factIds });
  }
  if (profile.stories.some(story => !seen.has(story.id) && changedLinks(story, profile.facts, facts))) return;
  return [...stories.values()];
}

function editProfile(profile: Profile, edits: Profile): Profile | undefined {
  if (!profile.version || !Array.isArray(edits.facts) || !Array.isArray(edits.stories)) return;
  const facts = new Map(profile.facts.map(fact => [fact.id, fact]));
  const seen = new Set<string>();
  for (const edit of edits.facts) {
    const old = facts.get(edit?.id);
    if (!old || seen.has(old.id) || typeof edit.confirmed !== "boolean") return;
    seen.add(old.id);
    const { value, disclosure, confirmed, roleId } = edit;
    facts.set(old.id, { ...old, value, disclosure, confirmed, roleId });
  }
  const stories = updateStories(profile, [...facts.values()], edits.stories);
  if (stories) return { ...profile, version: profile.version + 1, facts: [...facts.values()], stories };
}

function markdown(profile: Profile) {
  const escape = (text: string) => text.replace(/([\\`*_[\]<>#|~])/g, "\\$1").replace(/\r?\n/g, "  \n  ");
  const lines = ["# Профиль опыта", "", "## Факты", ""];
  const numbers = new Map(profile.facts.map((fact, index) => [fact.id, index + 1]));
  for (const fact of profile.facts) {
    const role = fact.roleId ? " · Роль №" + numbers.get(fact.roleId) : "";
    const status = fact.confirmed ? "Подтверждён" : "Не подтверждён";
    const topic = fact.negative && fact.requirement ? " · Нет опыта по требованию «" + escape(fact.requirement) + "»" : "";
    lines.push("- " + numbers.get(fact.id) + ". " + factLabels[fact.kind] + " — " + escape(fact.value) + topic +
      " · " + fact.disclosure + " · " + status + role);
  }
  lines.push("", "## Профессиональные истории", "");
  for (const story of profile.stories) {
    lines.push(escape(story.text), "", "Факты № " + story.factIds.map(id => numbers.get(id)).join(", "), "");
  }
  return lines.join("\n");
}

async function save(session: Session, before: Profile, profile: Profile) {
  if (!validProfile(profile)) return invalid;
  if (!await writeProfile(session, before, profile)) return { status: 413, data: { error: "tooLarge" } };
  return { status: 200, data: profile };
}

async function preview(session: Session, profile: Profile, body: unknown, key?: string) {
  const input = body as { selection: unknown; text: string };
  if (Object.keys(input).some(field => !["text", "selection", "version"].includes(field))) return invalid;
  if (!isProviderKey(key) || !isSelection(input.selection) ||
      !validText(input.text, 100000) || input.text.includes(key) || input.selection.model.includes(key)) return invalid;
  if (!await hasConsent(session, input.selection.provider)) {
    return { status: 403, data: { error: "consentRequired" } };
  }
  if (JSON.stringify(profile).includes(key)) return invalid;
  try {
    const draft = await analyze(profile, input.text, input.selection, key);
    const signingKey = await previewKey(session);
    return { status: 200, data: { ...draft, proof: proof(session, signingKey, draft).toString("hex") } };
  } catch (error) {
    if (error instanceof ProviderFailure && error.failure === "invalidKey") {
      return { status: 422, data: { error: "invalidKey" } };
    }
    return { status: 502, data: { error: error instanceof ProviderFailure ? error.failure : "invalidDraft" } };
  }
}

function approve(session: Session, profile: Profile, body: object) {
  if (!("approved" in body) || body.approved !== true) return invalid;
  const draft = body as unknown as Preview;
  if (!reviewed(session, draft)) return conflict;
  const next = merge(profile, draft);
  return next ? save(session, profile, next) : invalid;
}

export async function profileRequest(session: Session, method: string, path: string, body: unknown, providerKey?: string) {
  const profile = await readProfile(session);
  if (path === profilePath && method === "GET") return { status: 200, data: profile };
  if (path === exportPath && method === "GET" && profile.version) {
    return { status: 200, data: { markdown: markdown(profile) } };
  }
  if (!body || typeof body !== "object" || !("version" in body)) return invalid;
  if (body.version !== profile.version) return conflict;
  if (method === "POST" && path === previewPath) return preview(session, profile, body, providerKey);
  if (method === "PATCH" && path === profilePath) {
    const next = editProfile(profile, body as unknown as Profile);
    if (next) return save(session, profile, next);
  }
  if (method === "POST" && path === approvePath) return approve(session, profile, body);
  return invalid;
}
