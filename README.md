# Cover Letter Little Helper

A Russian-language Chrome side panel for drafting cover letters from a CV and vacancy interviews. The applicant reviews and submits each application.

One TypeScript AWS Lambda backend runs LangGraph.js. Choose local AWS emulation or a real AWS deployment. Both use the applicant’s AI provider key. Real AWS resources can incur charges even after switching back to local mode. See the [expense warning](docs/costs.md#confirmation).

## Design guide

- [MVP](docs/mvp.md), [glossary](CONTEXT.md) and [resolved questions](docs/requirements-review.md)
- [Lambda decision](docs/adr/0009-lambda-modes.md), [architecture](docs/architecture.md) and [agent](docs/agent.md)
- [API](docs/api.md), [data](docs/data-model.md), [security](docs/security.md) and [costs](docs/costs.md)
- [Implementation roadmap](docs/implementation-plan.md)

[Run locally](LOCAL.md) or [deploy a personal AWS stack](docs/aws.md). Each cloud user operates and pays for their own stack. The project provides no shared backend.
