# Backend API for both execution modes

Both modes expose the same /v1 contracts. The extension binds each operation to a verified deployment. Use authenticated transport and a deployment-scoped bearer token after pairing. For provider calls pass a separate transient provider credential, never in URLs or logged bodies. No AWS credentials cross this boundary.

| Method and path | Contract |
|---|---|
| GET /health | Check version, mode, deployment ID and capabilities. AWS also returns the 12-digit account ID in owner. |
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

Deletion requires a valid device token and an exact JSON body with `confirm: true` and the selected `deploymentId`. The server blocks writes, removes the deployment’s records, then returns `deleted: true` with the retired ID. The server assigns a new ID and keeps a receipt containing only the retired ID and deletion flag. A device can verify the receipt through `GET /health` with the retired ID in `X-Deployment-Id` and no credentials. Clear local copies only after a matching confirmation.

The local process runs the owner maintenance command on the private Docker network before accepting traffic and periodically thereafter. It resumes interrupted deletion and removes expired chats after checking their stored revision and deadline. AWS runs the same maintenance code on a five-minute schedule. During deletion the active deployment ID is absent, so older servers reject the volume until cleanup finishes.

Example turn

```json
{"operationId":"op7","expectedRevision":4,"action":"answer","text":"I led eight developers."}
```

Actions include start, answer, skip, generate, revise and retry. A retry supplies the previous operation ID and a fresh idempotency key. Reject stale revisions or changed inputs under a reused ID. Authenticate ownership before every read or write.

Use streamed JSON events with operation ID, chat ID, sequence and type. Support progress, delta, letterSaved, approvalRequired, usage, done and error. The extension discards stale display events after switching targets. Never retry a paid action automatically. On reconnect retrieve status from the original backend only. Distinguish unavailable backend, invalid or revoked deployment token, expired chat, conflict, invalid key, provider error and uncertain completion. Never silently route to cloud.

Keep DOM extraction, active-tab verification, clipboard and manual submission inside Chrome. Page messages cannot choose the backend or supply credentials.
