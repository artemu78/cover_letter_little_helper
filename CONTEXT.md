# Cover Letter Little Helper

The applicant draws on their professional experience to write a cover letter for a specific vacancy.

## Language

**CV**:
A document presenting the applicant’s experience from a particular professional perspective. The current workflow uses one CV as the starting point for the Experience Profile.
_Avoid_: Résumé

**Experience Profile**:
A living record of the applicant’s professional experience, including details learned in conversation that may be absent from the CV. The same work can involve concurrent roles, such as developer and tech lead.

**Vacancy**:
A specific job opening at an employer.

**Cover Letter**:
A letter tailored to a vacancy using relevant experience from the applicant’s Experience Profile.

**Experience Fact**:
A detail about the applicant’s professional experience. Clear, non-sensitive interview facts enter the Experience Profile automatically after the next successful letter generation or AI-generated revision. Ambiguous or conflicting details require clarification first.

**Sensitive Experience Fact**:
An experience fact that a prospective employer might view negatively. Saving it to the Experience Profile requires the applicant’s explicit approval.

**Disclosure Level**:
The applicant’s rule for using a saved Experience Fact in cover letters. The applicant can change it at any time. Sensitive Experience Facts default to Private.

- **Public** — The agent may include the fact in any relevant cover letter.
- **Private** — The selected AI provider receives the fact for reasoning and recommendations. The agent must keep it out of cover letters.
- **Ask first** — The agent needs explicit permission to include the fact in each application. Approval for one application does not carry over to another.

**Vacancy Chat**:
A conversation dedicated to one vacancy. Each new vacancy starts a fresh chat. Experience Facts saved from the applicant’s answers remain available across chats through the shared Experience Profile, subject to their disclosure levels.

**Chat History**:
The complete saved conversation for a vacancy, including details the applicant declined to add to the Experience Profile. The applicant can revisit it until the chat expires after 24 hours of applicant inactivity. The agent working on another vacancy can access only the shared Experience Profile for information learned in previous chats.

**Unknown Requirement**:
A vacancy requirement for which the Experience Profile and current Vacancy Chat lack enough information to determine whether the applicant meets it. By default, the agent asks about every such requirement unless the applicant skips it or ends the interview early. A confirmed lack of experience counts as a known answer.

**Skip**:
The applicant’s choice to leave the current requirement unanswered and continue the interview. Skipping provides no evidence about the applicant’s qualifications.

**Generate now**:
The applicant’s choice to end the interview early and draft the Cover Letter using only known facts permitted for this application.

**Negative Answer**:
An explicit statement that the applicant lacks a skill, qualification, or experience. After successful generation and explicit approval, the agent immediately saves it in the Experience Profile and asks again at the first relevant vacancy at least 90 days after the applicant last gave or reconfirmed the answer.

**Contextual Follow-up**:
A question about the applicant’s experience prompted by a specific vacancy requirement. It explores relevant projects, responsibilities, challenges, or results only as far as needed to address that requirement.

**Suggested Assumption**:
A plausible outcome the agent proposes to help the applicant recall an achievement, based on what a successful change would typically accomplish. It remains unverified until the applicant confirms it.
A Cover Letter may describe an unconfirmed outcome only as the intended purpose of the work, including when the applicant chooses Generate now. Claims of achieved results require the applicant’s confirmation.

**Professional Story**:
A narrative account of a specific work experience linked to the Experience Facts it describes. It gives context about the situation, the applicant’s contribution, and any known outcome.
