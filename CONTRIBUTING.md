# Contributing to Renaski

Thank you for considering a contribution. Renaski handles sensitive career information, so privacy and factual integrity are part of every change.

## Before opening an issue

- Search existing issues and documentation.
- Use a minimal synthetic example.
- Remove names, employers, resumes, transcripts, compensation, contact details, credentials, local usernames, and machine-specific paths.
- Use private vulnerability reporting for security or privacy exposures.

The project does not currently use Discussions or advertise `good first issue` tasks.

## Propose a change

For a focused bug fix or documentation correction, open an issue or pull request with the problem and expected behavior.

For a larger feature, describe:

- the user problem;
- who experiences it;
- the current workaround;
- the proposed outcome;
- privacy, security, migration, and external-service implications;
- what should remain out of scope.

An implementation may be declined when the project cannot maintain it safely.

## Development setup

Follow [Development](docs/development.md). Use Node.js 22 or newer and synthetic data.

Create a branch from the current default branch. Keep the change focused and avoid unrelated formatting or refactoring.

## Product and data rules

- Keep discovery provenance visible.
- Do not let AI output verify a career claim.
- Preserve the distinction between achievements, targets, proposals, context, and gaps.
- Keep consequential external actions explicit and reviewable.
- Do not enable an experimental integration by default without approval.
- Do not add scraping or source access that violates provider terms.
- Do not add real personal information to fixtures, screenshots, tests, comments, or documentation.

## Tests and evidence

Include tests for changed behavior and failure paths. For schema changes, test both a new installation and an upgrade.

Report:

- commands run;
- results;
- any skipped check and why;
- platforms and architectures tested;
- privacy, security, dependency, and migration impact.

A skipped privacy scan is not a passing privacy scan.

## Documentation and screenshots

Update user-facing documentation when behavior changes. Mark capabilities as shipped, validated, experimental, or planned.

Screenshots and recordings must use a synthetic persona and invented employers, roles, achievements, salaries, contacts, and transcripts.

## Pull requests

Use the pull request template. A pull request should explain the problem, the chosen behavior, important trade-offs, tests, and risk.

Maintainers may ask for changes, split the work, or close a proposal that does not fit the product direction or maintenance capacity.

## Licensing

By submitting a contribution, you agree that it may be distributed under the repository's source license, [MIT](LICENSE).
