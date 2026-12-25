---
status: superseded by ADR-0009
---

# Run LangGraph.js in the Chrome extension service worker

Supersedes ADR-0001, ADR-0002 and ADR-0005. Keep TypeScript and the per-chat LangGraph design from ADR-0004. Run orchestration in the Manifest V3 worker, persist state in local IndexedDB and connect directly to user-selected providers using user-owned credentials.

Eliminating the relay removes operator access to keys and application hosting costs. The trade-offs are device-local data, no app account or sync, and possible interruption on browser or worker shutdown. Provider support must be verified in the packaged extension. Never silently introduce a proxy.
