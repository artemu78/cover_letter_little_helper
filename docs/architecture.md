# Lambda architecture

[ADR-0009](adr/0009-lambda-modes.md) replaces the browser-only approach. The Manifest V3 worker coordinates tabs and messaging. LangGraph.js runs exclusively in the selected backend.

```mermaid
flowchart LR
  Page[Job site] <--> Extension[React side panel and Chrome integration]
  Extension --> Choice{Active backend}
  Choice -->|Loopback| Local[SAM emulated Lambda]
  Choice -->|Confirmed HTTPS| AWS[Real Lambda]
  Local <--> Disk[(DynamoDB Local)]
  AWS <--> DB[(DynamoDB)]
  Local --> Provider[Selected AI provider]
  AWS --> Provider
```

## Environments

| Concern | Local AWS emulation | Real AWS |
|---|---|---|
| Setup | Run SAM CLI and Docker with persistent DynamoDB Local | Deploy a personal SAM stack in your own AWS account and connect to its endpoint |
| Address | Paired loopback endpoint | Confirmed HTTPS origin |
| Authentication | Local deployment token | Separate cloud deployment token |
| Availability | Requires running host and containers | Independent of applicant machine |
| AWS cost | No AWS service usage intended | Each applicant pays their own AWS charges |

Use [SAM local start-api](https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/using-sam-cli-local-start-api.html) with explicit local routes. Attach the function container to a private Docker network with [DynamoDB Local](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/DynamoDBLocal.UsageNotes.html) and a persistent volume. Bind the host API only to loopback. Use dummy AWS credentials and require the local database endpoint. Refuse startup if missing. Never inherit a real AWS profile, resolve cloud secrets or send CloudWatch logs in emulation. AI provider calls still use the internet. See [token pairing](security.md#pairing-and-revocation).

Proposed cloud transport uses a [streaming Lambda Function URL](https://docs.aws.amazon.com/lambda/latest/dg/configuration-response-streaming.html). Authenticate each request before processing. A public endpoint can incur invocation charges before rejection. Validate the invocation boundary before launch.

## Execution

```mermaid
sequenceDiagram
  participant E as Extension
  participant L as Selected Lambda
  participant D as Selected database
  participant P as AI provider
  E->>L: Authenticated turn with operation ID and transient key
  L->>D: Claim operation and load snapshot
  L->>P: Inference
  P-->>L: Stream
  L-->>E: Progress and provisional text while connected
  L->>D: Commit letter and pending merge
  L->>D: Merge eligible facts
  E->>L: Reconnect to same deployment
  L-->>E: Committed state
```

Cloud streaming can continue after disconnect. Do not equate SAM emulation with cloud streaming. Test first-byte timing and disconnects separately. If local delivery buffers, evaluate a local streaming adapter exposing the same application events. Do not claim streaming parity until tested. A stopped runtime cannot finish work.

Scope settings, cached chats, requests and consent by deployment and applicant. A mode change detaches observers without redirecting outstanding work. Reconnecting restores the selected deployment only. No implicit data copy, migration, resource provisioning or teardown.
