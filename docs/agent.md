# Agent workflow

Run LangGraph.js in the same TypeScript Lambda handler in local emulation and real AWS. Use one [thread](https://docs.langchain.com/oss/javascript/langgraph/persistence) per deployment, applicant and vacancy chat. Store serializable checkpoints or explicit node-boundary state in the selected DynamoDB. Never rely on warm function memory.

Each applicant action starts a bounded run from committed state. Finish the invocation at a question or approval request. Reconstruct the next run from durable state and the new answer. Resolve credentials from the authenticated request at call time, outside graph state. Respect the [recovery contract](data-model.md#recovery).

```mermaid
flowchart TD
  Load[Read latest profile and chat] --> Budget{Context fits?}
  Budget -->|Near capacity| Summary[Warn and summarize older messages]
  Summary --> Check{Fits after summary?}
  Check -->|No| Stop[Ask for larger model]
  Check -->|Yes| Assess
  Budget -->|Yes| Assess[Identify unknown requirements]
  Budget -->|Impossible| Stop
  Assess -->|Outstanding question| Ask[Ask one contextual question]
  Ask --> Wait[Save turn and await applicant]
  Wait -->|New interaction| Load
  Assess -->|Ready, Generate now or revise| Draft[Stream draft using starting snapshot]
  Draft -->|Failure| Retry[Keep previous letter and offer manual retry]
  Draft -->|Success| Save[Save letter as assistant message]
  Save --> Extract[Classify new facts from answers]
  Extract --> Merge[Commit eligible facts once]
  Merge --> Review[Request consent or clarification if needed]
```

## Interview policy

1. CV import has its own review flow. Extract structured facts and linked stories from local text. Show additions, changes and contradictions. Apply approved changes only. Preserve overlapping roles, existing permissions and facts omitted from a newer CV.
2. On each interview interaction read the full saved profile including Private facts. Include the current conversation only. A single generation keeps its starting disclosure snapshot. No mid-stream cancellation when another chat changes a fact.
3. Identify every unknown requirement, including employer questions. Ask one at a time with relevant follow-ups. A known gap counts as answered. Revisit saved negative answers on the first relevant vacancy at least 90 days after the last answer. Skip leaves a question unknown. Generate now ends interviewing. Omit unapproved material and never infer consent from either action.
4. Distinguish purpose from achieved results. Confirm estimates. Never turn a suggested outcome into a measured result. Resolve employer instructions that conflict with personal preferences for this vacancy alone. Privacy and accuracy always prevail.
5. Produce a dense introduction and relevant evidence. Exclude potentially damaging information from the first draft and revisions. Use only permitted facts, including individually filtered story details. Do not display a rationale. Every successful AI revision adds a message. The latest is active.

## Commit rules

Take the successful letter ID and the range of new applicant answers as the merge identity. Use structured candidates with supporting answer IDs. Reject claims derived solely from the generated text, vacancy or assistant speculation. Classify sensitivity only after successful generation. Commit clear changes conditionally against the latest profile, skipping unchanged facts. Reconcile concurrent edits by fact ID and version. Ask about contradictions before replacing data.

Store unresolved candidates inside the chat. Negative or sensitive facts require explicit approval. Late approval immediately finishes that candidate’s merge without redrafting. Sensitive facts default to Private. A declined candidate must stay excluded from future extraction of the same answer. Approval to store never implies approval to disclose. Manual letter edits do not train preferences or initiate merges.

Treat generation and enrichment failures separately. A failed merge leaves the letter usable. Offer a manual retry for the failed step only, with a fresh credential if needed. No automatic provider retries, including SDK retries. Never copy provider keys into recovery records.

## Context and prompts

Compute usable input as model context minus output reserve and request overhead. At 80% warn in Russian and summarize older turns, retaining decisions, open questions, instructions and pending evidence. Preserve originals until expiry. If fixed content alone cannot fit, request a larger model. Never compress the profile. For unknown limits, surface provider errors and allow model changes.

Proposed versioned Markdown prompts cover CV extraction, interview, drafting, post-generation fact extraction, and summarization. Keep immutable instructions first, serialize the profile consistently, and append conversation turns when possible. Cache reuse is opportunistic. Show reported token totals per chat with incomplete coverage marked. Avoid counting cached tokens twice when included in input.

Provider adapters for OpenRouter, OpenAI, Anthropic, Gemini, DeepSeek and RouterAI must normalize model listing, streaming, usage, completion and failures. Manual model entry covers missing catalogs. Validate structured responses before mutation. Test support per model, including streaming and context metadata, before advertising compatibility.
