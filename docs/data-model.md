# DynamoDB model

Use the same schema with DynamoDB Local on persistent disk and DynamoDB in AWS. Each deployment is independent. Resolve the sole applicant from the verified deployment token. The internal uid stays stable across token rotation. Never accept an owner ID from the page. Store the original CV and provider settings only in Chrome.

| Partition | Sort key | Data |
|---|---|---|
| USER#uid | APPLICANT | Status, access generation, profile version, personal instructions, provider consent |
| USER#uid | TOKEN#id | Token verifier, deployment ID, device label, access generation and revocation status |
| USER#uid | CV#version#part | Approved extracted text chunks |
| USER#uid | FACT#id | Value, role links, disclosure, confirmation, answeredAt, version |
| USER#uid | STORY#id | Narrative and linked facts |
| USER#uid | CHAT#cid | Site, vacancy ID, title, activity, expiry, letter ID, counters and revision |
| USER#uid#CHAT#cid | VACANCY#part | Description, URL and language preferences |
| USER#uid#CHAT#cid | MSG#sequence | Interview messages and all generated revisions |
| USER#uid#CHAT#cid | OP#id | Phase, lease, result ID, merge marker |
| USER#uid#CHAT#cid | CANDIDATE#id | Pending facts, decisions and evidence references |
| USER#uid#CHAT#cid | STATE#part | Summary, scope permissions and graph checkpoints |

Query the owner’s live headers for history and newest matching vacancy. Paginate results. Pasted descriptions always create a new chat. Chunk large text below the DynamoDB item limit. Keep lasting facts independent of chat transcripts. Never persist provider keys.

## Recovery

Conditionally claim operations against applicant status and access generation, chat revision and deadline. Different chats can proceed independently. Persist the applicant answer before inference. Commit completed letter and pending merge marker together. Merge facts conditionally against the latest profile version. Keep prior letters on failed revision. Retry failed enrichment separately from generation. An expired operation lease indicates uncertain completion. Never infer that a provider did not charge.

## Expiry

Use last applicant activity plus 24 hours. Deny expired access immediately on every read and write. Index headers by deadline. Sweep with a scheduled AWS function or local companion process, including on local startup. Recheck deadlines before deleting children, then remove headers last. A stopped local host cannot erase data until restart. [DynamoDB TTL](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html) is delayed and cannot enforce the deadline alone. On applicant data deletion block late writes, revoke tokens and purge all owned partitions.
