# Implementation roadmap

Design only. Use synthetic data for early validation. No real AWS resources are provisioned by this plan.

## 1. Prove local Lambda first

Build one TypeScript handler with LangGraph.js and an emulated API route. Run SAM CLI with Docker and persistent DynamoDB Local. Supply dummy AWS credentials, verify isolation from real AWS, and start with a simulated provider. Validate single-use pairing, rotation, revocation, rejection of wrong-deployment tokens, streaming, disconnect handling, restart recovery, cleanup and concurrent chats. Stop the local endpoint and verify no cloud request occurs.

## 2. First usable application

Create the monorepo with extension, backend, shared contracts, prompts and SAM infrastructure. Deliver a Russian side panel, explicit mode selection, local CV extraction, initial profile review, one provider and site adapter, pasted vacancy, interview and draft. Test approval after generation, manual retries, 24-hour expiry and profile export.

## 3. Prove real AWS separately

Document how each user deploys, updates and removes their own stack. Verify region, endpoint trust, teardown of billable resources and actual prices. Build a manual deploy.sh with validation, tests, build, change preview, named account and region, expense acknowledgement and deployment. Use alerts only. Never deploy from a merge or merely selecting cloud mode. Before a separately authorized deployment, test warning cancellation, endpoint mismatch, and disabled cross-mode transfer with mock endpoints.

Run the shared contract suite on the authorized deployment. Close Chrome during streaming, reopen, and verify one saved letter without duplicate charges. Compare duration and data consumption with the cost model. Test applicant data deletion separately from stack teardown.

## 4. Complete release coverage

Test all six provider adapters and three job sites, personal instructions, drafts, privacy, approvals, redacted diagnostics and public store disclosures. Verify deployment switching during active requests, isolation between deployments and independently revocable devices, manual fallback, no automatic submission and consent before first cloud use. Build a release archive for manual review.
