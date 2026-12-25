import { TransactGetItemsCommand, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { setTimeout as delay } from "node:timers/promises";
import type { Chat, Event, Message, Turn } from "@helper/contracts";
import { db, TableName } from "./database.ts";
import type { authorize } from "./devices.ts";

type Access = NonNullable<Awaited<ReturnType<typeof authorize>>>["access"];
type Update = Pick<Event, "type" | "text" | "tokens" | "uncertain">;
interface Operation {
  turn: Turn;
  attempt: string;
  lease: number;
  events: Event[];
}

const State = Annotation.Root({ messages: Annotation<Message[]>() });
const graph = new StateGraph(State)
  .addNode("simulate", async ({ messages }, config) => {
    const emit = config.configurable!.emit as (event: Update) => Promise<void>;
    const answer = messages.at(-1)!.text;
    const previous = messages.at(-2);
    const prefix = previous ? "Продолжаем. Получен ответ: " : "Получен ответ: ";
    const reply = prefix + answer;
    for (const text of [prefix, answer]) {
      await delay(1200);
      await emit({ type: "delta", text });
    }
    await emit({ type: "usage", tokens: reply.length });
    return { messages: [...messages, { role: "assistant" as const, text: reply }] };
  })
  .addEdge(START, "simulate")
  .addEdge("simulate", END)
  .compile();

function parseTurn(body: unknown): Turn | undefined {
  if (!body || typeof body !== "object") return;
  const { operationId, expectedRevision, text, action, retryOf } = body as Turn;
  if (typeof operationId !== "string" || !/^[\w-]{1,64}$/.test(operationId) ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 ||
      typeof text !== "string" || !text.trim() || text.length > 2000) return;
  if (Object.keys(body).some(key => !["operationId", "expectedRevision", "action", "text", "retryOf"].includes(key))) return;
  if (action === "answer" && retryOf === undefined) return { operationId, expectedRevision, action, text };
  if (action === "retry" && typeof retryOf === "string" && /^[\w-]{1,64}$/.test(retryOf)) {
    return { operationId, expectedRevision, action, text, retryOf };
  }
}

const key = (name: string) => ({ name: { S: name } });
const conflict = { status: 409, data: { error: "conflict" } };
const missing = { status: 404, data: { error: "unknown" } };
const terminal = (op: Operation) => ["done", "error"].includes(op.events.at(-1)!.type);
const uncertain = { type: "error", uncertain: true } as const;

export async function conversation(access: Access, chatId: string, operationId: string | undefined, body: unknown, attempt: string) {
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
      ...(update.type === "done" ? [putChat(chat.revision - 1)] : []),
    ] }));
    op.events = next.events;
  }
  try {
    const output = await graph.invoke({ messages: chat.messages }, { configurable: { emit }, recursionLimit: 3 });
    chat.messages = output.messages;
    delete chat.active;
    chat.revision++;
    await emit({ type: "done" });
  } catch {
    await emit(uncertain);
  }
  return { status: 200, data: op.events };
}

async function readOperation(chatId: string, id: string): Promise<Operation> {
  const result = await db.send(new TransactGetItemsCommand({
    TransactItems: [{ Get: { TableName, Key: key("operation#" + chatId + "#" + id) } }],
  }));
  return JSON.parse(result.Responses![0].Item!.data.S!);
}
