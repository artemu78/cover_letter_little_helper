import type { Answer, Message } from "@helper/contracts";

// The last two exchanges include the open question and current answer.
// Keep applicant wording verbatim and use the recorded requirement for resolved questions.
export function summarize(messages: Message[], answers: Answer[] = [], letters: number[] = []): Message[] {
  const cutoff = messages.length - 4;
  if (cutoff <= 0) return messages;
  const requirements = new Map(answers.map(answer => [answer.index, answer.requirement]));
  const drafts = new Set(letters);
  const earlier = messages.slice(0, cutoff).map(({ role, text }, index) => {
    if (role === "applicant") return { answer: text };
    if (drafts.has(index)) return { draft: index };
    const requirement = requirements.get(index + 1);
    if (requirement) return { requirement };
    return { assistant: text };
  });
  return [
    { role: "applicant", text: JSON.stringify({ earlier }) },
    ...messages.slice(cutoff),
  ];
}
