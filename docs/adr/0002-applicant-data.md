---
status: reinstated by ADR-0009
---

# Store applicant data in a central backend database

A shared backend database gives each applicant access to their own extracted CV content, Experience Profile, vacancies, chats, and letters across devices without having to reconcile separate browser copies. The service must isolate each applicant’s records and support data export and account deletion. [Provider keys](0001-provider-keys.md) remain device-local between requests.

## CV file storage

Chrome stores the original PDF or DOCX locally on the importing device. DynamoDB stores the extracted CV content for access across devices. The backend retains no copy of the original file.
