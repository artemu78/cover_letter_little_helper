---
status: reinstated by ADR-0009
---

# Keep provider keys on each device and relay them per request

To support server-side agent orchestration without maintaining a credential database, the extension stores provider keys locally in Chrome on each device and sends the selected key over HTTPS for each inference request. The backend can read the key and uses it only to authenticate that request to the selected provider. Exclude keys from persistent storage on the server, logs, traces, error reports, prompts, and chat history.
