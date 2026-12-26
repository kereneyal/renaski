# Security policy

Renaski handles sensitive information about people's professional lives: resumes, career evidence, applications, interview notes and provider credentials. It runs locally by default, while configured integrations may connect to external services.

Treat suspected data exposure as a security issue even when the affected application runs only on a user's computer.

## Report a vulnerability privately

Use [GitHub private vulnerability reporting](https://github.com/kereneyal/renaski/security/advisories/new) for the Renaski project. Do not open a public issue for a suspected exploitable vulnerability or data exposure.

A useful report includes:

- The affected release, commit or platform, if known.
- Minimal steps to reproduce using synthetic data.
- The observed behavior, expected behavior and potential impact.
- Relevant redacted logs or screenshots.
- A suggested mitigation, if you have one.

Do not send real resumes, interview transcripts, career records, API keys, tokens, backup recovery codes, database files or other personal information. Use the smallest synthetic example that demonstrates the issue.

There is no bug-bounty program. We aim to acknowledge good-faith reports within a few days and will credit the reporter with their permission when appropriate.

## Areas worth reviewing

Renaski processes untrusted input, stores local data and can use configured external services. Relevant security issues include:

- Prompt injection that crosses the boundary between instructions and external data.
- Server-side request forgery, URL validation bypasses and unexpected network requests.
- Cross-site scripting, authentication or access-control errors in the local dashboard.
- Exposure of career data, secrets, tokens or backup contents.
- Command execution through imported content, AI CLI integrations or file handling.
- Unsafe archives, document parsing, restore operations or filesystem paths.
- Missing consent enforcement, incorrect telemetry disclosure, or data transmitted outside configured purposes.
- Unsafe test or migration access to non-disposable databases.
- Dependency, signing, update, packaging and release-chain weaknesses.

Development product health measurement uses consent controls and has external transmission disabled. Report unintended transmission, identifiers or personal data in telemetry, or failures to honor consent. No live external analytics rollout is implied by this policy.

## Supported versions

| Version | Security support |
| --- | --- |
| Latest published desktop release ([release page](https://github.com/kereneyal/renaski/releases/latest)) | Supported |
| Current source on the default branch | Supported |
| Older releases and unsupported snapshots | Upgrade recommended; no routine backports |

Windows internal builds are development artifacts, not supported public desktop releases. Platform-specific public availability is listed in the [README](./README.md).

## How we handle reports

The maintainer will assess the impact, reproduce the issue where possible, prepare a fix and coordinate disclosure when appropriate. A fix in development is not considered released until it passes the relevant checks and release controls.

Please allow time to investigate and prepare a fix before publishing reproduction details. Credit and disclosure timing will be discussed with the reporter where appropriate.

## Safe research

Test only systems and data you own or have permission to use. Avoid privacy violations, disruption, persistence and access to other people's information. Stop after demonstrating the issue with the least data necessary.

Keep the default local dashboard boundary unless you have an explicitly authorized environment for testing network exposure. Do not run tests or exploit proofs against a real personal career database.

For an explanation of what Renaski stores locally, when it may contact other services and how backups and secrets are handled, see the [privacy guide](https://github.com/kereneyal/renaski/blob/main/docs/privacy.md).
