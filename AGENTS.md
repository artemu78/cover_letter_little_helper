## Agent skills

### Issue tracker

GitHub Issues via the gh CLI.
See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default Matt Pocock triage labels.
See `docs/agents/triage-labels.md`.

### Domain docs

Single-context project with a shared domain glossary
and architectural decision records.
See `docs/agents/domain.md`.

### SonarQube Cloud PR reviews

When reviewing a GitHub PR, check its SonarCloud analysis. Use
`sonar_cover_letter` with `search_sonar_issues_in_projects`, passing
`projectKeys: ["artemu78_cover_letter_little_helper"]` and the PR number
as a string in `pullRequest`.

If MCP is unavailable, query the public report with
`curl -fsS "https://sonarcloud.io/api/issues/search?componentKeys=artemu78_cover_letter_little_helper&pullRequest=16&resolved=false&ps=100"`
using the actual PR number. Paginate with `p` if needed. Verify findings
against the PR diff and cite the file, line, and rule. Report missing
analysis or access errors separately from an empty list of findings.
