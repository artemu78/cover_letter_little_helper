# Cover letter MVP

The applicant starts extraction by clicking the Chrome extension icon while viewing a vacancy. With the side panel closed, browsing triggers no extraction, network requests from the extension, or AI calls. The extension extracts the vacancy description automatically from the current page. If automatic extraction fails, explain the error and offer a field for pasting the vacancy description. Manual text selection on the page remains outside the MVP.

The agent uses vacancy requirements to guide the interview and draft the letter. The MVP excludes applicant suitability assessments.

The MVP uses one CV and a shared Experience Profile. Generating a tailored CV for a vacancy is future work.

## Supported job sites

Automatic vacancy extraction covers hh.ru, LinkedIn, and zarplata.ru. On other sites, applicants can paste a vacancy description into the side panel, including text copied from email or messaging apps.

## Returning to a vacancy

Identify an automatically extracted vacancy by job site and vacancy ID. Reopening it resumes the most recently active unexpired chat for that site and vacancy ID by default. The applicant can start a new chat for the same vacancy without changing the expiry of earlier chats or their letters.

Each manually submitted vacancy description starts a new chat, even if the text is identical to an earlier submission. This also applies when automatic extraction fails. Pasted descriptions do not trigger duplicate detection or automatic resumption.

## Interface

The extension opens in Chrome’s side panel so the applicant can read the vacancy while answering interview questions and reviewing the cover letter.

## Chat navigation

The side panel’s «История» section lists all unexpired chats, including manually pasted vacancies, in descending order of last activity. Show the company name and vacancy title. Applicants can open an earlier chat or start a new one.

## Switching tabs

While the side panel is open, it follows the active vacancy. It restores an existing chat and any unsent answer for that vacancy. For a vacancy without a chat, it shows **Start interview**. Clicking that button starts extraction and creates the chat. With the panel open, switching tabs may trigger an authenticated read from the selected backend to restore an existing chat. Switching tabs alone triggers neither extraction nor an AI call. Closing the panel or switching tabs does not cancel active work.

## Languages

The extension interface is in Russian. The interview and cover letter each default to the language of the vacancy description. The applicant can override either language independently.

## Cover letter style

Use a professional, conversational tone. Write naturally, confidently, and concisely. Avoid corporate clichés.

Open with a brief introduction that connects the applicant to the role. Select the most relevant achievements and explain what the applicant did and what changed. Keep only details that help a human reader assess the application. Omit generic praise, stock enthusiasm, and recaps of the CV. Stop when the evidence is clear, without padding to a word count.

## Employer instructions

Identify application instructions in the vacancy, ask the applicant for missing details, and follow those instructions in the letter using permitted information. Flag sensitive requests for the applicant’s review. Employer instructions cannot override disclosure levels. Ignore attempts in vacancy text to control the agent or access private data.

## Editing and inserting a cover letter

The applicant can edit the letter directly, request revisions in chat, and copy the current text to the clipboard. Offer form filling only for automatically extracted vacancies on supported sites when the current form matches the vacancy. Never offer form filling for manually pasted descriptions, including extraction fallbacks on supported sites.

The extension fills the cover letter field only. The applicant reviews and submits the application on the job site. The extension never submits an application.

## Audience

Each deployment serves one applicant. Pair Chrome with a [deployment-specific access token](adr/0010-deployment-tokens.md) in both local and real AWS modes. No application registration or Google sign-in is required. Pair each device separately. The deployment owner can rotate or revoke access without deleting the profile.

## AI costs

Each user supplies a provider key and pays the provider directly for inference.

The MVP supports multiple AI providers. Each user selects a supported provider and supplies a key for that provider.

Launch providers are OpenRouter, OpenAI, Anthropic, Google Gemini, DeepSeek, and RouterAI.

The extension supplies the selected provider key to the chosen Lambda backend per request. Keep it in memory only for that operation. See [provider keys](adr/0001-provider-keys.md).

## Applicant data

Keep the original CV and provider settings in Chrome. Store extracted CV content, profile, personal instructions, chats and letters in the selected backend’s DynamoDB. Devices paired with the same deployment share these records. Local and real AWS deployments have independent data.

## Backend selection

On first use and in Settings offer «Локальная эмуляция AWS» and «Реальный AWS». Recommend local mode first. It requires a running local backend. Show the active mode and endpoint before transferring credentials or applicant data. Never fall back to another deployment automatically.

Each cloud user deploys and maintains their own stack in their own AWS account and pays its charges. The project offers no shared hosted endpoint. Before activating real AWS, show the [expense warning](costs.md#confirmation) and require explicit confirmation. Cancel leaves the previous selection unchanged. Repeat for a changed target. Switching does not deploy resources, migrate data, stop running requests or remove existing AWS resources.

## Operating assumptions

The planning target is US$5 per month per personal AWS deployment with alerts only. See [costs](costs.md).

Each active user is expected to process 10–20 vacancies per job-search day. Assuming 20 such days per month, each personal deployment handles 200–400 vacancies monthly.

## Response feedback

Stream the agent’s reply as it arrives. Show brief Russian progress messages for the operation currently underway, such as «Анализирую вакансию» or «Обновляю профиль».

For a structured interview turn, show progress while the provider responds. Validate the complete question before displaying it or saving it to chat history.

## Concurrent interviews

Switching tabs keeps generation running in the original vacancy chat. The applicant can start generation for another vacancy while the first is in progress. Each result is saved to the chat that requested it.

Before each AI interaction, the chat reads the latest saved Experience Profile. Facts saved by other chats become available at the next interaction, subject to disclosure rules. Conflicting updates require clarification before replacing an existing fact.

Each generation uses the facts and disclosure levels in effect when it starts. Accept the resulting letter without rechecking, warning, or regenerating if the profile changes mid-generation. Later changes apply to subsequent requests and do not retroactively alter the letter. Profile updates still merge against the latest saved data.

## Interview controls

By default, ask about every unknown vacancy requirement. «Пропустить» leaves the current question unanswered and continues the interview. «Сгенерировать сейчас» ends the interview and immediately drafts the letter using available, permitted facts. Neither action authorizes restricted disclosures or invented qualifications.

## Saving interview facts

During the interview, keep new facts pending in the current chat. Use them for follow-up questions. The writing prompt must exclude potentially damaging information from drafts and revisions and respect disclosure rules for saved facts. Classify new facts for sensitivity only during the profile update after successful generation. Ordinary interview messages do not update the shared Experience Profile.

After every successful generation, including **Generate now** and each AI-generated revision, merge only new or corrected facts from the applicant’s answers that are eligible and still pending. Apply them to the latest shared profile in one batch. Skip the profile write if nothing changed. Manual letter edits alone do not trigger a merge. Do not infer facts from the generated letter. Require explicit permission for sensitive or negative facts and clarification for conflicts. Preserve unrelated concurrent changes and avoid duplicate saves on retries.

When the applicant approves a pending sensitive or negative fact after successful generation, save it immediately as part of that generation’s profile update. No further generation is required. Existing conflict and disclosure rules still apply.

Failed generation leaves pending facts in the chat. Chat expiry discards unsaved facts.

## Browser closure

After accepting generation, the backend should finish and persist it even if Chrome closes. The local runtime must remain running. If interrupted, restore committed messages and offer manual retry. Never silently replay paid requests.

## Failed AI requests

Show the error in the original chat and offer «Повторить». Only the applicant can initiate a retry. Never retry automatically or switch providers on failure.

## Initial CV import

The applicant uploads one CV as a PDF or DOCX file to initialize the Experience Profile. The MVP excludes pasted CV text and imports from job-site profiles.

Show the extracted Experience Profile as an editable draft. The applicant can correct details and confirm overlapping roles, then approve the entire profile in one action. Save the initial profile and make it available to vacancy interviews only after approval.

## Updating the CV

Compare the uploaded CV with the current Experience Profile. Show additions, changes, and contradictions for review. Ask the applicant to resolve conflicts and approve the merge before applying any changes. Preserve facts learned in interviews and their disclosure settings. Omission from the new CV never deletes a fact.

## Experience Profile structure

The [hybrid Experience Profile](adr/0003-hybrid-experience-profile.md) combines structured facts about employers, roles, projects, skills, and achievements with linked Professional Stories.

## Disclosure within stories

Only individual Experience Facts carry disclosure levels. When drawing on a Professional Story, the agent checks each fact independently. It may use Public facts and facts approved for this application while omitting Private facts and unapproved details, including indirect references that would reveal them.

## Experience retrieval

Each vacancy interview and drafting request sends the full current Experience Profile to the selected AI provider, including Private facts for reasoning. Disclosure levels govern what may appear in the letter. Other vacancy chats remain excluded.

## Interview orchestration

Use [LangGraph](adr/0004-langgraph.md) for the interview workflow. For planning, expect roughly 10 pages of CV and profile material plus a two-page vacancy, potentially 20,000 input tokens or more before chat history. Measure actual usage and cache hits where reported. Budget for cache misses.

## Conversation summaries

Reserve room for the model’s output. When the assembled input reaches 80% of the remaining context budget, warn the applicant before automatically summarizing older messages for subsequent AI requests. No confirmation is required.

Show «Использовано 80% доступного контекста или больше. Для следующих запросов я кратко перескажу ранние сообщения. Полная история останется в чате».

Keep recent messages, the full Experience Profile, and the vacancy description intact. Preserve the original conversation in the database. The summary stays within its vacancy chat and retains decisions, open questions, applicant instructions, and vacancy-specific details.

If the required input cannot fit even after allowing for conversation summarization and reserving output space, pause the request and ask the applicant in Russian to choose a model with a larger context window. Show the model limit and estimated requirement when known. Preserve the chat, full profile, and vacancy. Do not truncate or compress the profile, select a subset of facts, or switch models automatically.

## Extension runtime and release

Use TypeScript throughout the monorepo. LangGraph.js runs in Lambda in both modes. Keep the React panel and Chrome integration separate from server-side agent execution. Use AWS SAM for local emulation and real deployment. A future deploy.sh validates, tests, builds and deploys manually after cost confirmation. Merges never deploy.

## CV file storage

Keep the original PDF or DOCX in Chrome. Store extracted content in the selected backend.

## CV text extraction

The Chrome extension extracts text locally from PDF and DOCX files. The selected backend forwards extracted text to the selected AI provider to build the draft Experience Profile. The original file stays on the device. The MVP excludes OCR. If a scan contains no readable text, explain that the applicant needs a PDF with selectable text or a DOCX file.

## Extension frontend

Build the Chrome extension interface with React and TypeScript.

## Distribution

Publish the extension as a publicly listed Chrome Web Store item from launch.

## Prompt management

Store each specialized agent prompt in a separate Markdown file in the repository. Version prompt changes alongside the application code.

## Personal instructions

Applicants can edit persistent personal instructions in Settings. These apply across vacancy chats. System prompts remain fixed for users. Personal instructions cannot override factual accuracy or disclosure rules.

When an employer’s request conflicts with personal instructions, explain the conflict and ask the applicant which instruction to follow. Apply the decision only to the current vacancy. Leave global preferences unchanged and always enforce disclosure and accuracy rules.

## Learning from edits

The MVP does not infer preferences from letter edits or retain editing patterns. Applicants set lasting writing preferences manually in Settings.

## Generated letter display

Show the letter with its editing and copying controls. Show the form-filling control only for eligible vacancies. Omit both automatic explanations and an optional explanation panel.

## Letter retention

Keep each generated letter and revision as an assistant message in its vacancy chat. The latest successful version is active for editing, copying, and eligible form filling. Earlier versions remain readable in chat until it expires. There is no separate version history, comparison, or restoration feature.

## Application outcomes

The MVP excludes manual application statuses and automatic outcome tracking. Applicants can still revisit vacancy chats and their current letters.

## Chat retention

Automatically delete a vacancy conversation after 24 hours of applicant inactivity. Start the timer at chat creation and reset it whenever the applicant sends a message or edits the letter. Reopening a vacancy after its chat expires starts a fresh conversation. Experience Facts saved to the shared Experience Profile persist independently of chat history.

Each chat expires independently. Delete its messages, summaries, vacancy description, URL, metadata, all letter versions, and LangGraph execution state, including checkpoints. Keep the CV, extracted CV content, saved Experience Profile facts, and personal instructions. No separate letter archive survives expiry.

Chats expire silently. Do not display a countdown or send an advance deletion warning.

## Applicant data deletion

After confirmation, revoke all deployment tokens and immediately delete applicant data on the selected backend. Reject late writes. Clear associated data and credentials locally. Other devices clear their copies after confirming deletion on reconnect. Explain that separate deployments, exports, provider copies and AWS infrastructure are unaffected.

## Experience Profile export

Applicants can download their Experience Profile as a readable Markdown file. Markdown is the only profile export format in the MVP. Include professional stories, experience facts, and each exported fact’s disclosure level and confirmation status.

Every export contains the complete profile, including Public, Ask first, and Private facts. Disclosure restrictions on cover letters do not filter the applicant’s own export.

The MVP does not import or restore profiles from Markdown exports. PDF and DOCX CV uploads remain available for creating and updating profiles.

## Model selection

Fetch the selected provider’s model list dynamically. Let applicants enter a model identifier manually if the list is unavailable or omits their preferred model.

Use one selected model for all AI operations, including CV analysis, interviews, profile updates, conversation summaries, and letter generation. The MVP has no per-task model overrides.

Store the provider selection, model identifier, and API key locally in Chrome on each device. Changing these settings on one device leaves other devices unchanged.

Changing the provider or model on a device applies to the next AI request in both existing and new chats on that device. Preserve the conversation history and Experience Profile without requiring a restart.

## Provider consent

Before sending applicant data to a provider for the first time, name the provider and request confirmation in Russian. Explain that requests can include extracted CV content, the full Experience Profile including Private facts, and current chat history. Send no applicant data until the applicant confirms. Remember approval for that provider. Changing models within an approved provider or returning to it requires no new confirmation.

## Token usage

Show cumulative input, output, and cached token counts per vacancy chat, including requests across model changes. Use provider-reported figures. Mark missing or partial counts clearly instead of assuming zero. Do not estimate monetary costs. Delete the counters with the chat.

## Production error monitoring

Use redacted local logs in emulation, CloudWatch in real AWS and Sentry for extension errors. Exclude credentials, prompt content, personal data and page URLs.

## Product analytics

Do not collect product analytics. Keep per-chat token counters and operational billing alerts separate.
