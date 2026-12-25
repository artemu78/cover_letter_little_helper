# MVP consistency review

All 12 findings are resolved. The decisions below are reflected in the MVP specification and glossary.

## Wording conflicts

1. **Resolved — Exhaustive interview and early drafting.** [Interview controls](mvp.md#interview-controls) allow skipping a question or ending the interview early without overriding disclosure or accuracy rules.
2. **Resolved — Negative answers and deferred saving.** Saving requires successful generation and explicit approval. The 90-day interval starts at the answer or reconfirmation.
3. **Resolved — Tab switching and browsing.** [Switching tabs](mvp.md#switching-tabs) may retrieve a chat while the panel is open. Browsing never starts extraction or inference.

## Decision review

4. **Resolved — Privacy before the first save.** The [writing prompt](mvp.md#saving-interview-facts) excludes potentially damaging details. Classification happens only after successful generation.
5. **Resolved — Late approval.** Explicit approval immediately completes the pending [profile update](mvp.md#saving-interview-facts) without another generation.
6. **Resolved — Concurrent corrections.** [Generation uses the starting snapshot](mvp.md#concurrent-interviews), including disclosure levels. Later profile changes apply to subsequent requests. Profile writes still check for conflicts.
7. **Resolved — Letter history.** [All generated versions](mvp.md#letter-retention) stay in chat until expiry. Only the latest is active.
8. **Resolved — Small model context.** [Pause and request a larger context window](mvp.md#conversation-summaries) when summarizing older messages cannot make the required input fit.
9. **Resolved — Navigation.** [History](mvp.md#chat-navigation) includes all unexpired chats. Reopening a recognized vacancy resumes the most recently active matching chat.
10. **Resolved — Manual vacancies.** [Editing and copying](mvp.md#editing-and-inserting-a-cover-letter) remain available. Manually pasted vacancies never support form filling.
11. **Resolved — Applicant data deletion.** [Delete applicant data](mvp.md#applicant-data-deletion) and revoke tokens within the selected deployment. Other devices clear local copies after confirmation on reconnect.
12. **Resolved — Cross-provider disclosure.** [Ask once per provider](mvp.md#provider-consent) before sharing applicant data and remember approval.
