# Security policy

## Report a vulnerability privately

Use GitHub private vulnerability reporting for `kereneyal/renaski`. Do not open a public issue for a suspected vulnerability.

Include:

- the affected version or commit;
- reproduction steps;
- the security impact;
- relevant logs with personal data and credentials removed;
- a suggested mitigation, if you have one.

Do not send real resumes, interview transcripts, career records, API keys, tokens, backup recovery codes, or database files. Use a minimal synthetic example.

There is currently no bug-bounty program. The project will acknowledge good-faith reports and may credit the reporter with permission.

## Useful areas to review

Renaski runs locally, but it processes untrusted content and can connect to configured services. Reports are especially useful when they concern:

- prompt-injection paths that escape the intended boundary around job descriptions, pasted text, or transcripts;
- server-side request forgery or URL-validation bypasses;
- cross-site scripting in the local dashboard;
- exposure of resumes, career evidence, transcripts, secrets, or tokens;
- dashboard access beyond the configured local boundary;
- command execution through imported content or CLI integrations;
- unsafe archive, document, backup, restore, or file-path handling;
- dependency, packaging, signing, update, or release-chain weaknesses.

## Supported versions

Before the first signed public release, security support applies to the current source snapshot on the default branch. After releases begin, this section must name the supported release line and update policy.

## Disclosure process

The project will reproduce the issue, assess its impact, prepare a fix, and coordinate disclosure with the reporter when appropriate. A development fix is not treated as released until the relevant tests and release controls pass.

## Safe research

Test only systems and data you own or have permission to use. Avoid privacy violations, service disruption, persistence, and access to other people's information. Stop after proving the issue with the least data necessary.
