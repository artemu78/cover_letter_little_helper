import type { Answer, Chat, Message, Turn } from "@helper/contracts";
import { complete } from "./providers.ts";

export function completeChat(turn: Turn, key: string, prompt: string, emit: Parameters<typeof complete>[4],
  chat: Chat, context: object, history = chat.messages) {
  const fixed = { role: "applicant" as const, text: JSON.stringify(context) };
  return complete(turn.selection!, key, [...history, fixed], prompt, async event => {
    if (event.type !== "delta") await emit(event);
  }, {
    limits: turn.limits,
    compact: () => [...summarize(history, chat.answers, chat.letterIndices), fixed],
  });
}

// The last two exchanges include the open question and current answer.
// Keep applicant wording verbatim and use the recorded requirement for resolved questions.
export function summarize(messages: Message[], answers: Answer[] = [], letters: number[] = []): Message[] {
  const cutoff = messages.length - 4;
  if (cutoff <= 0) return messages;
  const requirements = new Map(answers.map(answer => [answer.index, answer.requirement]));
  const drafts = new Set(letters);
  const questions = new Map<string, number>();
  const earlier = messages.slice(0, cutoff).map(({ role, text }, index) => {
    if (role === "applicant") return { answer: text };
    if (drafts.has(index)) return { draft: index };
    const requirement = requirements.get(index + 1);
    if (requirement) {
      const repeated = questions.get(text);
      if (repeated !== undefined) return { requirement, sameQuestionAs: repeated };
      questions.set(text, index);
      return { requirement, question: text };
    }
    return { assistant: text };
  });
  return [
    { role: "applicant", text: JSON.stringify({ earlier }) },
    ...messages.slice(cutoff),
  ];
}
