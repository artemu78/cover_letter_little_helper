import { TransactionCanceledException, ScanCommand, type AttributeValue, TransactGetItemsCommand, TransactWriteItemsCommand, type TransactWriteItem } from "@aws-sdk/client-dynamodb";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { setTimeout as delay } from "node:timers/promises";
import { legacyPrompt } from "./interview.ts";
import {
  decisions, letterLimit, validText, validId, languages, supportsSimulation, isVacancy, isDeploymentId, isLimits, isSelection, isProviderKey, type LanguageChoices, type ChatSummary,
  type Chat, type Event, type Message, type Turn, type Profile, type Merge, type LearningDecision,
} from "@helper/contracts";
import { summarize } from "./context.ts";
import { respond } from "./letter.ts";
import { hasConsent } from "./consent.ts";
import { profileWrites, readProfile } from "./profile-store.ts";
import { extract, markMerge, merge } from "./learning.ts";
import { complete, ProviderFailure, providerTimeout } from "./providers.ts";
import { chunks, db, TableName } from "./database.ts";
import { writeChecks, type authorize } from "./devices.ts";
import { reportTurnFailure } from "../contracts/diagnostics.ts";

type Session = NonNullable<Awaited<ReturnType<typeof authorize>>>;
type Update = Omit<Event, "chatId" | "operationId" | "sequence">;
interface Operation {
  started?: number;
  answeredAt?: number;
  turn: Turn;
  attempt: string;
  lease: number;
  events: Event[];
}

const State = Annotation.Root({ messages: Annotation<Message[]>() });
const graph = new StateGraph(State)
  .addNode("respond", async ({ messages }, config) => {
    const generate = config.configurable!.generate as (messages: Message[]) => Promise<string>;
    const reply = await generate(messages);
    return { messages: [...messages, { role: "assistant" as const, text: reply }] };
  })
  .addEdge(START, "respond")
  .addEdge("respond", END)
  .compile();

async function simulate(messages: Message[], emit: (event: Update) => Promise<void>) {
  const answer = messages.at(-1)!.text;
  const previous = messages.at(-2);
  const prefix = previous ? "Продолжаем. Получен ответ: " : "Получен ответ: ";
  const reply = prefix + answer;
  for (const text of [prefix, answer]) {
    await delay(1200);
    await emit({ type: "delta", text });
  }
  await emit({ type: "usage", tokens: reply.length });
  return reply;
}

function addUsage(chat: Chat, update: Update) {
  const usage = chat.usage ??= { incomplete: [] };
  for (const field of ["input", "output", "cached"] as const) {
    const value = update.usage?.[field];
    if (value !== undefined) usage[field] = (usage[field] ?? 0) + value;
    else if (!usage.incomplete.includes(field)) usage.incomplete.push(field);
  }
}

function accountUsage(chat: Chat, op: Operation) {
  if (!op.turn.selection) return;
  const events = op.events.filter(event => event.type === "usage");
  for (const event of events) addUsage(chat, event);
  if (!terminal(op) && !events.length) addUsage(chat, { type: "usage" });
}

function validLanguages(value?: LanguageChoices) {
  return value && typeof value === "object" && Object.keys(value).length === 2 &&
    typeof value.interview === "string" && Object.hasOwn(languages, value.interview) &&
    typeof value.letter === "string" && Object.hasOwn(languages, value.letter);
}

function parseTurn(body: unknown): Turn | undefined {
  if (!body || typeof body !== "object") return;
  const { operationId, expectedRevision, text, action, retryOf, selection, limits, languages, decision } = body as Turn;
  if (typeof operationId !== "string" || !/^[\w-]{1,64}$/.test(operationId) ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      typeof text !== "string" || !text.trim() || text.length > 2000) return;
  if (Object.keys(body).some(key => !["operationId", "expectedRevision", "action", "text", "retryOf", "selection", "limits", "languages", "decision"].includes(key))) return;
  if (languages !== undefined && !validLanguages(languages)) return;
  if (selection !== undefined && !isSelection(selection)) return;
  if (limits !== undefined && (!selection || !isLimits(limits))) return;
  if (decision !== undefined && typeof decision !== "string") return;
  const fields = { operationId, expectedRevision, text, selection, limits, languages, decision };
  if (action === "answer" && retryOf === undefined) return { ...fields, action };
  if (action === "retry" && typeof retryOf === "string" && /^[\w-]{1,64}$/.test(retryOf)) {
    return { ...fields, action, retryOf };
  }
}

const key = (name: string) => ({ name: { S: name } });
const operationKey = (chatId: string, id: string) => key("operation#" + chatId + "#" + id);
const conflict = { status: 409, data: { error: "conflict" } };
const missing = { status: 404, data: { error: "unknown" } };
const historyFull = { status: 413, data: { error: "historyFull" } };
const transactionLimit = 4 * 1024 * 1024;
const bytes = (value: object) => Buffer.byteLength(JSON.stringify(value));

// Keep half the transaction free for the reply, streamed events, learning
// metadata and DynamoDB item overhead. A SHA-256 fingerprint takes 67 JSON bytes.
function fitsTurn(chat: Chat, turn: Turn, profile?: Profile) {
  const fingerprints = chat.vacancy ? (profile?.facts.length ?? 0) * 67 : 0;
  return bytes(chat) + bytes(turn) + fingerprints <= transactionLimit / 2;
}
const terminal = (op: Operation) => ["done", "error"].includes(op.events.at(-1)!.type);
const running = (op: Operation, now: number) => !terminal(op) && op.lease > now;
const uncertain = { type: "error", uncertain: true } as const;

function replay(chat: Chat, op: Operation, turn: Turn | undefined, chatId: string) {
  if (turn && JSON.stringify(op.turn) !== JSON.stringify(turn)) return conflict;
  if (!terminal(op) && op.lease <= Date.now()) {
    if (chat.active === op.turn.operationId) accountUsage(chat, op);
    op.events.push({ chatId, operationId: op.turn.operationId, sequence: op.events.length, ...uncertain });
  }
  if (turn) return { status: terminal(op) ? 200 : 202, data: op.events };
  return { status: 200, data: { ...chat, attempt: op.attempt, turn: op.turn, events: op.events } };
}

async function validateProvider(session: Session, chat: Chat, turn: Turn, providerKey?: string) {
  const invalid = { status: 400, data: { error: "invalid" } };
  if (!turn.selection) {
    const choices = turn.languages ?? chat.languages;
    if (chat.vacancy && choices && !supportsSimulation(choices, true)) {
      return { status: 400, data: { error: "unsupportedLanguage" } };
    }
    return providerKey === undefined ? undefined : invalid;
  }
  if (!isProviderKey(providerKey)) return invalid;
  const prompt = [session.preferences.instructions, turn.text, turn.selection.model,
    JSON.stringify(chat.vacancy ?? {}), chat.letter?.text ?? "", ...chat.messages.map(message => message.text)];
  if (prompt.some(value => value.includes(providerKey) || /[a-f0-9]{96}/i.test(value))) return invalid;
  if (!await hasConsent(session, turn.selection.provider)) {
    return { status: 403, data: { error: "consentRequired" } };
  }
}

async function canStart(chatId: string, chat: Chat, turn: Turn, now: number) {
  if (chat.revision !== turn.expectedRevision) return false;
  if (chat.decision && chat.decision.kind !== "question") {
    const options = decisions[chat.decision.kind];
    if (!turn.decision || !Object.hasOwn(options, turn.decision) ||
      options[turn.decision as keyof typeof options] !== turn.text) return false;
  } else if (turn.decision) return false;
  if (turn.action === "answer") return !chat.active;
  if (!chat.active || chat.active !== turn.retryOf || chat.messages.at(-1)?.text !== turn.text) return false;
  const previous = await readOperation(chatId, chat.active);
  return !running(previous, now);
}

function summary(id: string, chat: Chat): ChatSummary {
  const { title, employer, site, vacancyId } = chat.vacancy ?? {
    title: "Чат", employer: "Работодатель не указан",
  };
  return { id, title, employer, site, vacancyId, expires: chat.expires };
}

export async function history() {
  const chats: ChatSummary[] = [];
  let cursor: Record<string, AttributeValue> | undefined;
  do {
    const page = await db.send(new ScanCommand({
      TableName, ConsistentRead: true, ExclusiveStartKey: cursor,
      FilterExpression: "begins_with(#name, :prefix) AND expires > :now",
      ProjectionExpression: "#name, summary, expires",
      ExpressionAttributeNames: { "#name": "name" },
      ExpressionAttributeValues: { ":prefix": { S: "chat#" }, ":now": { N: String(Date.now()) } },
    }));
    for (const item of page.Items ?? []) {
      const id = item.name.S!.slice(5);
      const expires = Number(item.expires.N);
      chats.push(item.summary ? JSON.parse(item.summary.S!) : summary(id, { expires, calls: 0, messages: [], revision: 0 }));
    }
    cursor = page.LastEvaluatedKey;
  } while (cursor);
  return chats.filter(chat => chat.expires > Date.now()).sort((a, b) => b.expires - a.expires);
}

export async function createChat(session: Session, body: unknown) {
  if (!isVacancy(body)) return { status: 400, data: { error: "invalid" } };
  const id = crypto.randomUUID();
  const chat: Chat = { vacancy: body, revision: 0, calls: 0, messages: [], expires: Date.now() + 86400000 };
  await db.send(new TransactWriteItemsCommand({ TransactItems: [
    ...writeChecks(session), ...putChat(id, chat),
  ] }));
  return { status: 201, data: summary(id, chat) };
}

const chatPart = (chatId: string, index: number) => key(index ? "chat-part#" + chatId + "#" + index : "chat#" + chatId);

async function snapshot(chatId: string, head?: Record<string, AttributeValue>) {
  if (!head) return;
  const count = Number(head.parts?.N ?? 1);
  if (count === 1) return head.data.S;
  const result = await db.send(new TransactGetItemsCommand({
    TransactItems: Array.from({ length: count }, (_, index) => ({ Get: { TableName, Key: chatPart(chatId, index) } })),
  }));
  const parts = result.Responses!;
  if (parts[0].Item?.revision.N !== head.revision.N) throw new Error("Chat changed during read");
  return parts.map(part => part.Item!.data.S!).join("");
}

async function loadChat(chatId: string) {
  const result = await db.send(new TransactGetItemsCommand({
    TransactItems: [{ Get: { TableName, Key: key("chat#" + chatId) } }],
  }));
  const data = await snapshot(chatId, result.Responses![0].Item);
  if (!data) return missing;
  const chat: Chat = JSON.parse(data);
  if (chat.expires <= Date.now()) return { status: 410, data: { error: "expired" } };
  return { chat };
}

export async function restoreChat(chatId: string) {
  const result = await loadChat(chatId);
  if (!("chat" in result)) return result;
  const { chat } = result;
  const latest = chat.latest ?? chat.active;
  if (!latest) return { status: 200, data: chat };
  const operation = await readOperation(chatId, latest);
  return replay(chat, operation, undefined, chatId);
}

export async function editLetter(session: Session, chatId: string, body: unknown) {
  const edit = body as { expectedRevision: number; text: string };
  if (!edit || !Number.isSafeInteger(edit.expectedRevision) || !validText(edit.text, letterLimit) ||
    Object.keys(edit).length !== 2) return { status: 400, data: { error: "invalid" } };
  const result = await loadChat(chatId);
  if (!("chat" in result)) return result;
  const { chat } = result;
  if (!chat.letter || chat.revision !== edit.expectedRevision) return conflict;
  const operation = chat.active && await readOperation(chatId, chat.active);
  if (operation && running(operation, Date.now())) return conflict;
  const updated = {
    ...chat, letter: { ...chat.letter, text: edit.text }, revision: chat.revision + 1, expires: Date.now() + 86400000,
  };
  if (operation) {
    if (!terminal(operation)) accountUsage(updated, operation);
    delete updated.active;
    delete updated.latest;
  }
  await db.send(new TransactWriteItemsCommand({ TransactItems: [
    ...writeChecks(session), ...putChat(chatId, updated, chat.revision, chunks(chat).length),
  ] }));
  return { status: 200, data: updated };
}

function putChat(chatId: string, chat: Chat, revision?: number, previousParts = 1) {
  const data = chunks(chat);
  const items: TransactWriteItem[] = [{ Put: {
    TableName, Item: {
      ...chatPart(chatId, 0), summary: { S: JSON.stringify(summary(chatId, chat)) },
      data: { S: data[0] }, parts: { N: String(data.length) },
      revision: { N: String(chat.revision) }, expires: { N: String(chat.expires) },
    },
    ConditionExpression: revision !== undefined ? "revision = :revision AND expires > :now" : "attribute_not_exists(revision)",
    ExpressionAttributeValues: revision !== undefined ? { ":revision": { N: String(revision) }, ":now": { N: String(Date.now()) } } : undefined,
  } }];
  for (let index = 1; index < data.length; index++) {
    items.push({ Put: { TableName, Item: {
      ...chatPart(chatId, index), data: { S: data[index] }, expires: { N: String(chat.expires) },
    } } });
  }
  for (let index = data.length; index < previousParts; index++) {
    items.push({ Delete: { TableName, Key: chatPart(chatId, index) } });
  }
  return items;
}

function operationItem(chatId: string, op: Operation) {
  return {
    ...operationKey(chatId, op.turn.operationId),
    data: { S: JSON.stringify(op) }, count: { N: String(op.events.length) },
  };
}

async function startOperation(session: Session, chatId: string, chat: Chat, turn: Turn, attempt: string, now: number) {
  const revision = chat.expires ? turn.expectedRevision : undefined;
  const previousParts = chunks(chat).length;
  if (turn.action === "answer") chat.messages.push({ role: "applicant", text: turn.text });
  chat.revision++;
  chat.active = turn.operationId;
  chat.latest = turn.operationId;
  if (turn.action === "answer") chat.expires = now + 86400000;
  chat.calls++;
  // Finishing an interview can require a second call to draft the letter.
  const budget = chat.vacancy && turn.selection ? 2 * providerTimeout + 6000 : 15000;
  const prior = turn.retryOf && await readOperation(chatId, turn.retryOf);
  if (prior && !terminal(prior)) accountUsage(chat, prior);
  const op: Operation = {
    turn, attempt, started: now, answeredAt: prior ? prior.answeredAt ?? prior.started ?? now : now, lease: now + budget,
    events: [{ chatId, operationId: turn.operationId, sequence: 0, type: "progress" }],
  };
  await db.send(new TransactWriteItemsCommand({ TransactItems: [
    ...writeChecks(session), ...putChat(chatId, chat, revision, previousParts),
    { Put: {
      TableName, Item: operationItem(chatId, op), ConditionExpression: "attribute_not_exists(#key)",
      ExpressionAttributeNames: { "#key": "name" },
    } },
  ] }));
  return op;
}

// Learning from a preceding letter can commit while a revision is streaming.
// Only the active operation may apply its result to that newer chat revision.
async function finishTurn(chatId: string, initial: Chat, output: Chat, op: Operation,
  writes: TransactWriteItem[], profile?: Profile) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await loadChat(chatId);
    if (!("chat" in result) || result.chat.active !== op.turn.operationId) throw new Error("Superseded turn");
    const current = result.chat;
    const success = op.events.at(-1)?.type === "done";
    const updated = structuredClone(success ? output : current);
    updated.revision = current.revision + 1;
    if (success) {
      Object.assign(updated, {
        usage: current.usage, merges: current.merges, reviews: current.reviews, links: current.links,
      });
      delete updated.active;
      markMerge(updated, initial, op.turn, Date.now() + providerTimeout + 2000, profile);
    }
    accountUsage(updated, op);
    const items = [...writes, ...putChat(chatId, updated, current.revision, chunks(current).length)];
    try {
      await db.send(new TransactWriteItemsCommand({ TransactItems: items }));
      return updated;
    } catch (error) {
      if (!concurrentWrite(error)) throw error;
    }
  }
  throw new Error("Concurrent update");
}

function concurrentWrite(error: unknown) {
  return error instanceof TransactionCanceledException && error.CancellationReasons?.[0]?.Code !== "ConditionalCheckFailed";
}

async function runOperation(session: Session, chatId: string, chat: Chat, op: Operation,
  profile?: Profile, providerKey?: string, publish?: (event: Event) => void) {
  const { turn } = op;
  const initial = chat;
  async function emit(update: Update) {
    const sequence = op.events.length;
    if (Date.now() >= op.lease) throw new Error("Expired lease");
    const event = { chatId, operationId: turn.operationId, sequence, ...update };
    const next = { ...op, events: [...op.events, event] };
    const writes: TransactWriteItem[] = [
      ...writeChecks(session),
      { Put: { TableName, Item: operationItem(chatId, next), ConditionExpression: "#count = :count",
        ExpressionAttributeNames: { "#count": "count" }, ExpressionAttributeValues: { ":count": { N: String(sequence) } } } },
    ];
    if (update.type === "done" || update.type === "error") {
      chat = await finishTurn(chatId, initial, chat, next, writes, profile);
    } else {
      writes.push({ ConditionCheck: { TableName, Key: chatPart(chatId, 0),
        ConditionExpression: "expires > :now AND attribute_exists(revision)",
        ExpressionAttributeValues: { ":now": { N: String(Date.now()) } } } });
      await db.send(new TransactWriteItemsCommand({ TransactItems: writes }));
    }
    op.events = next.events;
    publish?.(event);
  }

  const next = structuredClone(chat);
  const generate = (messages: Message[]) => {
    if (chat.vacancy && profile) {
      const timing = { lease: op.lease, answeredAt: op.answeredAt! };
      return respond(next, turn, profile, session.preferences, emit, timing, providerKey);
    }
    if (!turn.selection) return simulate(messages, emit);
    const instructions = JSON.stringify({
      instructions: session.preferences.instructions, facts: profile!.facts, stories: profile!.stories,
    });
    return complete(turn.selection, providerKey!, messages, legacyPrompt + "\n" + instructions, emit, {
      limits: turn.limits, compact: () => summarize(messages),
    });
  };
  let failure: Update | undefined;
  try {
    const output = await graph.invoke({ messages: chat.messages }, { configurable: { generate }, recursionLimit: 3 });
    next.messages = output.messages;
    chat = next;
  } catch (error) {
    failure = error instanceof ProviderFailure ? { type: "error", failure: error.failure, notice: error.notice } : uncertain;
    reportTurnFailure(failure.failure);
  }
  await emit(failure ?? { type: "done" });
  const batch = chat.merges?.at(-1);
  if (!failure && batch?.letter === turn.operationId) {
    await enrich(session, chatId, chat, batch, providerKey, op.started! + 20000, profile);
  }
  return { status: 200, data: op.events };
}

export async function conversation(session: Session, chatId: string, operationId: string | undefined, body: unknown,
  attempt: string, providerKey?: string, publish?: (event: Event) => void) {
  const turn = operationId ? undefined : parseTurn(body);
  const id = operationId ?? turn?.operationId;
  if (!id) return { status: 400, data: { error: "invalid" } };
  const chatKey = key("chat#" + chatId);
  const opKey = operationKey(chatId, id);
  const result = await db.send(new TransactGetItemsCommand({
    TransactItems: [chatKey, opKey].map(Key => ({ Get: { TableName, Key } })),
  }));
  const [head, operation] = result.Responses!;
  const data = await snapshot(chatId, head.Item);
  const record = operation.Item?.data.S;
  const now = Date.now();
  const chat: Chat = data ? JSON.parse(data) : { revision: 0, calls: 0, messages: [], expires: 0 };
  if (data && chat.expires <= now) return { status: 410, data: { error: "expired" } };
  if (record && data) return replay(chat, JSON.parse(record), turn, chatId);
  if (!turn) return missing;
  // Only legacy clients can start a chat implicitly. A stale vacancy turn must
  // never recreate a swept chat, even if the original revision was zero.
  if (!data && (turn.expectedRevision !== 0 || isDeploymentId(chatId))) return missing;
  return acceptTurn(session, chatId, chat, turn, attempt, providerKey, publish);
}

async function acceptTurn(session: Session, chatId: string, chat: Chat, turn: Turn,
  attempt: string, providerKey?: string, publish?: (event: Event) => void) {
  const rejected = await validateProvider(session, chat, turn, providerKey);
  if (rejected) return rejected;
  const profile = turn.selection || chat.vacancy ? await readProfile(session) : undefined;
  if (turn.selection && !profile?.version) return { status: 403, data: { error: "profileRequired" } };
  if (profile && providerKey && JSON.stringify(profile).includes(providerKey)) {
    return { status: 400, data: { error: "invalid" } };
  }
  const now = Date.now();
  if (chat.expires && chat.expires <= now) return { status: 410, data: { error: "expired" } };
  if (!await canStart(chatId, chat, turn, now)) return conflict;
  if (!fitsTurn(chat, turn, profile)) return historyFull;
  const op = await startOperation(session, chatId, chat, turn, attempt, now);
  publish?.(op.events[0]);
  return runOperation(session, chatId, chat, op, profile, providerKey, publish);
}

async function readOperation(chatId: string, id: string): Promise<Operation> {
  const result = await db.send(new TransactGetItemsCommand({
    TransactItems: [{ Get: { TableName, Key: operationKey(chatId, id) } }],
  }));
  return JSON.parse(result.Responses![0].Item!.data.S!);
}

async function saveLearning(session: Session, chatId: string, before: Chat, next: Chat,
  change?: { profile: Profile; updated: Profile }) {
  const writes: TransactWriteItem[] | false = change
    ? profileWrites(session, change.profile, change.updated)
    : writeChecks(session);
  if (!writes) throw new Error("Profile too large");
  next.revision++;
  writes.push(...putChat(chatId, next, before.revision, chunks(before).length));
  // A combined profile and chat write can exceed the limit even when each
  // record fits independently. Leave the validated batch available for retry.
  if (bytes(writes) > transactionLimit - 64 * 1024) throw new Error("Learning transaction too large");
  await db.send(new TransactWriteItemsCommand({ TransactItems: writes }));
}

// Rebase validated candidates and the usage for this call together. The batch
// lease prevents a late completion from applying twice after a retry.
async function commitLearning(session: Session, chatId: string, batch: Merge, usage: Update[],
  candidates: NonNullable<Merge["candidates"]>) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const result = await loadChat(chatId);
    if (!("chat" in result)) return;
    const { chat } = result;
    const pending = chat.merges?.find(item => item.letter === batch.letter);
    if (!pending || pending.lease !== batch.lease) return;
    const profile = await readProfile(session);
    const next = structuredClone(chat);
    next.merges = next.merges!.filter(item => item.letter !== batch.letter);
    for (const event of usage) addUsage(next, event);
    const updated = merge(next, profile, candidates);
    try {
      await saveLearning(session, chatId, chat, next, updated && { profile, updated });
      return;
    } catch (error) {
      if (!concurrentWrite(error)) throw error;
    }
  }
  throw new Error("Concurrent update");
}

async function enrich(session: Session, chatId: string, chat: Chat, batch: Merge, key: string | undefined, deadline: number, startingProfile?: Profile) {
  let candidates = batch.candidates;
  const usage: Update[] = [];
  try {
    if (batch.selection && Date.now() + providerTimeout + 1000 > deadline) throw new Error("Insufficient time");
    if (!candidates) {
      const profile = startingProfile ?? await readProfile(session);
      candidates = await extract(chat, batch, profile, value => usage.push({ type: "usage", usage: value }), key);
    }
    await commitLearning(session, chatId, batch, usage, candidates);
  } catch (error) {
    // The letter is already durable. Preserve validated candidates for a write-only retry.
    console.error({ operation: "learning", failure: "retry" });
    const result = await loadChat(chatId);
    if (!("chat" in result)) return;
    const pending = structuredClone(result.chat);
    const retry = pending.merges?.find(item => item.letter === batch.letter);
    if (!retry || retry.lease !== batch.lease) return;
    delete retry.lease;
    retry.candidates = candidates;
    if (error instanceof ProviderFailure) retry.notice = error.notice;
    for (const event of usage) addUsage(pending, event);
    await saveLearning(session, chatId, result.chat, pending);
  }
}

async function retryLearning(session: Session, chatId: string, chat: Chat, decision: LearningDecision, key?: string) {
  const batch = chat.merges?.find(item => item.letter === decision.id);
  if (!batch || (batch.lease ?? 0) > Date.now()) return conflict;
  if (batch.selection && !batch.candidates) {
    if (!isProviderKey(key) || !isSelection(decision.selection) ||
        (decision.limits !== undefined && !isLimits(decision.limits)) ||
        decision.selection.model.includes(key) || JSON.stringify(chat).includes(key)) return conflict;
    if (!await hasConsent(session, decision.selection.provider)) return { status: 403, data: { error: "consentRequired" } };
  }
  const claimed = structuredClone(chat);
  const pending = claimed.merges!.find(item => item.letter === batch.letter)!;
  if (pending.selection && !pending.candidates) {
    pending.selection = decision.selection;
    pending.limits = decision.limits;
    delete pending.notice;
  }
  pending.lease = Date.now() + providerTimeout + 2000;
  await saveLearning(session, chatId, chat, claimed);
  await enrich(session, chatId, claimed, pending, key, Date.now() + 20000);
  return restoreChat(chatId);
}

export async function decide(session: Session, chatId: string, body: unknown, key?: string) {
  const decision = body as LearningDecision;
  if (!decision || !validId(decision.id) || !Number.isSafeInteger(decision.expectedRevision) ||
      !["save", "replace", "decline", "retry"].includes(decision.action)) {
    return { status: 400, data: { error: "invalid" } };
  }
  const result = await loadChat(chatId);
  if (!("chat" in result)) return result;
  const { chat } = result;
  if (chat.revision !== decision.expectedRevision || chat.active) return conflict;
  if (decision.action === "retry") return retryLearning(session, chatId, chat, decision, key);
  const review = chat.reviews?.find(item => item.fact.id === decision.id);
  if (!review || (decision.action !== "decline" && (review.linked || review.conflict !== (decision.action === "replace")))) return conflict;
  const next = structuredClone(chat);
  next.reviews = next.reviews!.filter(item => item.fact.id !== decision.id);
  if (decision.action === "decline") {
    next.declined ??= [];
    next.declined.push(review.answer);
    await saveLearning(session, chatId, chat, next);
  } else {
    const profile = await readProfile(session);
    const updated = merge(next, profile, [{ ...review, conflict: false, approved: true }]);
    await saveLearning(session, chatId, chat, next, updated && { profile, updated });
  }
  return restoreChat(chatId);
}
