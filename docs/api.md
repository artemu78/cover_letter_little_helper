# Backend API for both execution modes

Both modes expose the same proposed /v1 contracts. The extension binds each operation to a verified deployment. Use authenticated transport and a deployment-scoped bearer token after pairing. For provider calls pass a separate transient provider credential, never in URLs or logged bodies. No AWS credentials cross this boundary.

| Method and path | Contract |
|---|---|
| GET /health | Verified deployment identity, mode and capabilities before sending sensitive data |
| POST /pair | Redeem a short-lived single-use code for a device token on the verified deployment |
| GET, PATCH, DELETE /applicant | Read preferences, apply versioned changes or confirm deletion |
| POST /providers/{id}/consent | Record explicit approval before sharing applicant data |
| POST /providers/{id}/models | Fetch catalog, permit manual fallback |
| POST /cv/preview, POST /cv/approve | Preview extracted text, then commit reviewed changes against a base version |
| GET, PATCH /profile | Read profile or apply approved edits |
| GET /profile/export | Complete Markdown export |
| GET, POST /chats | List live chats or create a fresh chat |
| GET /chats/{id} | Restore messages, counters, approvals and active draft |
| POST /chats/{id}/turns | Start an operation and stream progress |
| POST /chats/{id}/decisions | Apply scoped approval, decline or clarification |
| PATCH /chats/{id}/letter | Save manual edit against draft revision |
| GET /chats/{id}/operations/{operationId} | Recover operation state without repeating inference |

Example turn

```json
{"operationId":"op7","expectedRevision":4,"action":"answer","text":"I led eight developers."}
```

Actions include start, answer, skip, generate, revise and retry. A retry supplies the previous operation ID and a fresh idempotency key. Reject stale revisions or changed inputs under a reused ID. Authenticate ownership before every read or write.

Use streamed JSON events with operation ID, chat ID, sequence and type. Support progress, delta, letterSaved, approvalRequired, usage, done and error. The extension discards stale display events after switching targets. Never retry a paid action automatically. On reconnect retrieve status from the original backend only. Distinguish unavailable backend, invalid or revoked deployment token, expired chat, conflict, invalid key, provider error and uncertain completion. Never silently route to cloud.

Keep DOM extraction, active-tab verification, clipboard and manual submission inside Chrome. Page messages cannot choose the backend or supply credentials.
