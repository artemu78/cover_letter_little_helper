import { TransactGetItemsCommand, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { setTimeout as delay } from "node:timers/promises";
import { isSelection, isProviderKey, type Chat, type Event, type Message, type Turn } from "@helper/contracts";
import { hasConsent } from "./consent.ts";
import { complete, ProviderFailure } from "./providers.ts";
import { db, TableName } from "./database.ts";
import type { authorize } from "./devices.ts";

type Session = NonNullable<Awaited<ReturnType<typeof authorize>>>;
type Update = Omit<Event, "chatId" | "operationId" | "sequence">;
interface Operation {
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

function parseTurn(body: unknown): Turn | undefined {
  if (!body || typeof body !== "object") return;
  const { operationId, expectedRevision, text, action, retryOf, selection } = body as Turn;
  if (typeof operationId !== "string" || !/^[\w-]{1,64}$/.test(operationId) ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      typeof text !== "string" || !text.trim() || text.length > 2000) return;
  if (Object.keys(body).some(key => !["operationId", "expectedRevision", "action", "text", "retryOf", "selection"].includes(key))) return;
  if (selection !== undefined && !isSelection(selection)) return;
  const fields = { operationId, expectedRevision, text, selection };
  if (action === "answer" && retryOf === undefined) return { ...fields, action };
  if (action === "retry" && typeof retryOf === "string" && /^[\w-]{1,64}$/.test(retryOf)) {
    return { ...fields, action, retryOf };
  }
}

const key = (name: string) => ({ name: { S: name } });
const conflict = { status: 409, data: { error: "conflict" } };
const missing = { status: 404, data: { error: "unknown" } };
const terminal = (op: Operation) => ["done", "error"].includes(op.events.at(-1)!.type);
const uncertain = { type: "error", uncertain: true } as const;

export async function conversation(session: Session, chatId: string, operationId: string | undefined, body: unknown,
  attempt: string, providerKey?: string) {
  const { access, preferences: { instructions } } = session;
  const turn = operationId ? undefined : parseTurn(body);
  const id = operationId ?? turn?.operationId;
  if (!id) return { status: 400, data: { error: "invalid" } };
  const chatKey = key("chat#" + chatId);
  const opKey = key("operation#" + chatId + "#" + id);
  const result = await db.send(new TransactGetItemsCommand({
    TransactItems: [chatKey, opKey].map(Key => ({ Get: { TableName, Key } })),
  }));
  const [snapshot, record] = result.Responses!.map(row => row.Item?.data.S);
  const now = Date.now();
  const chat: Chat = snapshot ? JSON.parse(snapshot) : { revision: 0, calls: 0, messages: [], expires: 0 };
  if (snapshot && chat.expires <= now) return { status: 410, data: { error: "expired" } };

  function event(update: Update, sequence: number): Event {
    return { chatId, operationId: id!, sequence, ...update };
  }
  if (record) {
    const op: Operation = JSON.parse(record);
    if (turn && JSON.stringify(op.turn) !== JSON.stringify(turn)) return conflict;
    if (!terminal(op) && op.lease <= now) {
      op.events.push(event(uncertain, op.events.length));
    }
    if (turn) return { status: terminal(op) ? 200 : 202, data: op.events };
    return { status: 200, data: { ...chat, attempt: op.attempt, turn: op.turn, events: op.events } };
  }
  if (!turn) return missing;
  if (turn.selection) {
    const prompt = [instructions, turn.text, turn.selection.model, ...chat.messages.map(message => message.text)];
    if (!isProviderKey(providerKey) || prompt.some(value => value.includes(providerKey) || /[a-f0-9]{96}/i.test(value))) {
      return { status: 400, data: { error: "invalid" } };
    }
    if (!await hasConsent(session, turn.selection.provider)) {
      return { status: 403, data: { error: "consentRequired" } };
    }
  } else if (providerKey !== undefined) return { status: 400, data: { error: "invalid" } };
  if (chat.revision !== turn.expectedRevision || chat.messages.length >= 40) return conflict;
  if (turn.action === "retry") {
    if (!chat.active || chat.active !== turn.retryOf || chat.messages.at(-1)?.text !== turn.text) return conflict;
    const previous = await readOperation(chatId, chat.active);
    if (previous.lease > now && !terminal(previous)) return conflict;
  } else {
    if (chat.active) return conflict;
    chat.messages.push({ role: "applicant", text: turn.text });
  }
  chat.revision++;
  chat.active = id;
  chat.expires = now + 86400000;
  chat.calls++;
  const op: Operation = {
    turn, attempt, lease: now + 15000, events: [event({ type: "progress" }, 0)],
  };
  const item = (value: Operation) => ({
    ...opKey, data: { S: JSON.stringify(value) }, count: { N: String(value.events.length) },
  });
  const putChat = (revision: number) => ({ Put: {
    TableName, Item: { ...chatKey, data: { S: JSON.stringify(chat) }, revision: { N: String(chat.revision) }, expires: { N: String(chat.expires) } },
    ConditionExpression: revision ? "revision = :revision AND expires > :now" : "attribute_not_exists(revision)",
    ExpressionAttributeValues: revision ? { ":revision": { N: String(revision) }, ":now": { N: String(Date.now()) } } : undefined,
  } });
  await db.send(new TransactWriteItemsCommand({ TransactItems: [
    { ConditionCheck: access }, putChat(turn.expectedRevision),
    { Put: {
      TableName, Item: item(op), ConditionExpression: "attribute_not_exists(#key)",
      ExpressionAttributeNames: { "#key": "name" },
    } },
  ] }));

  async function emit(update: Update) {
    const sequence = op.events.length;
    if (Date.now() >= op.lease) throw new Error("Expired lease");
    const next = { ...op, events: [...op.events, event(update, sequence)] };
    await db.send(new TransactWriteItemsCommand({ TransactItems: [
      { ConditionCheck: access },
      { Put: { TableName, Item: item(next), ConditionExpression: "#count = :count",
        ExpressionAttributeNames: { "#count": "count" }, ExpressionAttributeValues: { ":count": { N: String(sequence) } } } },
      ...(update.type === "done" ? [putChat(chat.revision - 1)] :
        update.type === "error" && turn!.selection ? [putChat(chat.revision)] : []),
    ] }));
    op.events = next.events;
  }
  const generate = (messages: Message[]) => turn.selection
    ? complete(turn.selection, providerKey!, messages, instructions, emit)
    : simulate(messages, emit);
  let failure: Update | undefined;
  try {
    const output = await graph.invoke({ messages: chat.messages }, { configurable: { generate }, recursionLimit: 3 });
    chat.messages = output.messages;
  } catch (error) {
    failure = error instanceof ProviderFailure ? { type: "error", failure: error.failure } : uncertain;
  }
  if (turn.selection) addUsage(chat, op.events.find(event => event.type === "usage") ?? { type: "usage" });
  if (!failure) {
    delete chat.active;
    chat.revision++;
  }
  await emit(failure ?? { type: "done" });
  return { status: 200, data: op.events };
}

async function readOperation(chatId: string, id: string): Promise<Operation> {
  const result = await db.send(new TransactGetItemsCommand({
    TransactItems: [{ Get: { TableName, Key: key("operation#" + chatId + "#" + id) } }],
  }));
  return JSON.parse(result.Responses![0].Item!.data.S!);
}
