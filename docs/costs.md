# Expenses by mode

## Confirmation

Show the selected endpoint and deployment owner before enabling real AWS. Require explicit acknowledgement before any cloud requests. A separate deployment action must identify the target AWS account and region, preview resources and repeat the warning.

> **Реальный AWS может повлечь расходы.** Вы разворачиваете сервер в своём аккаунте AWS и сами оплачиваете расходы. Lambda, DynamoDB, журналы и передача данных могут быть платными. Уведомления не ограничивают расходы. Переход на локальный режим не удаляет облачные ресурсы. Запросы к ИИ оплачиваются отдельно по тарифу вашего провайдера.
>
> «Понимаю, подключиться к AWS» / «Отмена»

For local mode show «Требуется запущенный локальный сервер. Эмуляция не использует облачные ресурсы AWS. Запросы к ИИ могут быть платными». Never default to cloud if local startup fails.

## Budget

Retain the US$5 monthly planning target per deployment and alerts only. [AWS Budgets notifications](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html) can lag. Unused free allowances, region, exposure of public endpoints, logging and provider latency affect the actual bill.

Illustrative US East calculation using [Lambda pricing](https://aws.amazon.com/lambda/pricing/). At 400 vacancies per user × 12 calls × 10 seconds × 0.5 GB, compute is 24,000 GB-seconds. At $0.0000166667 per GB-second that is about $0.40 before allowances, requests, database, logs and network. At 30 seconds it is about $1.20 for compute alone. Recheck account allowances, [DynamoDB](https://aws.amazon.com/dynamodb/pricing/) and [CloudWatch](https://aws.amazon.com/cloudwatch/pricing/) costs before deployment.

BYOK applies in both modes. No offline model is implied. Switching modes, deleting applicant data or uninstalling Chrome does not stop AWS billing. The resource owner must review retained databases, backups and logs when intentionally removing the deployment.
