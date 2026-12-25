# Run one Lambda backend in two selectable environments

Supersede ADR-0008 and reinstate ADR-0001, ADR-0002 and ADR-0005. The extension selects either local AWS emulation or real AWS. LangGraph.js, provider calls, and profile updates stay in the same Lambda codebase. Each deployment owns its own DynamoDB data.

Local emulation avoids AWS hosting charges but needs a running local process. Real AWS offers independent execution at potential financial cost. Warn before real usage and deployment. Never silently switch environments.

Each applicant deploys, operates and pays for a personal stack in their own AWS account. The project maintains no shared cloud service. This removes shared hosting expenses and requires each cloud user to manage updates and teardown.
