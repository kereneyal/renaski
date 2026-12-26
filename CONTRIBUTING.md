# Contributing to Renaski

Renaski started with a practical problem: job searches scatter career evidence, applications and interview preparation across different tools. Contributors can help make that experience easier to navigate while preserving privacy and the accuracy of career claims.

You are welcome to contribute code, product feedback, documentation, accessibility improvements, translations and reproducible bug reports.

## Find a useful contribution

- Report a problem you encountered. Explain what you were trying to do, what happened and what you expected.
- Improve documentation, especially where a first-time user could get stuck.
- Correct translations or help improve accessibility and keyboard navigation.
- Propose a supported job source, with its official access method, usage terms and coverage limits.
- Suggest a focused improvement to the application, the data model or a test.

Search [existing issues](https://github.com/kereneyal/renaski/issues) before starting. For a larger feature, open a proposal that explains the user problem, current workaround, desired outcome, trade-offs, data and privacy implications, and what is out of scope.

Use [private vulnerability reporting](./SECURITY.md) for suspected security or privacy exposures. Never include a real resume, transcript, contact, salary, credential, database, machine-specific path or other private data in a public issue, fixture or screenshot.

## Set up a local development checkout

Use Node.js 22 or newer, npm and Git. Renaski can use its embedded PostgreSQL database; Docker is optional.

```bash
git clone https://github.com/kereneyal/renaski.git
cd renaski
npm install
npm start
```

The dashboard normally opens at `http://127.0.0.1:4747`. See [Installation](./docs/install.md) and the [development guide](https://github.com/kereneyal/renaski/blob/main/docs/development.md).

Use a separate disposable database and synthetic data for development and tests. Follow the isolation requirements in the checkout you are working on. Never point a smoke test, migration drill or test harness at your personal installation, and never disable an isolation check to make a test pass.

Create a focused branch from the current default branch. Use small commits and clear subjects. Avoid unrelated formatting or refactoring. If you are contributing to the private development checkout, also follow its repository-specific architecture and operational guidance.

## Product and engineering rules

### Keep career information trustworthy

- Preserve source provenance and the difference between deterministic filtering and AI analysis.
- Keep achievements, targets, proposals, contextual experience and gaps distinct.
- AI wording must never make an unsupported statement a verified achievement.
- Consequential actions, including submitting an application or deleting data, must be explicit and reviewable.

### Protect privacy and control costs

- Use synthetic people, employers, job descriptions, resumes, compensation, transcripts and achievements in tests and screenshots.
- Never commit secrets, database files, backups, real logs or private privacy-scan terms.
- Test AI workflows with fixtures or mocks when practical. Do not introduce paid calls, third-party network requests or external telemetry into automated tests without explicit approval and isolation.
- For a new integration, document what leaves the device, why it is needed and how users control it. Experimental integrations must not be enabled by default without approval.

### Follow the source policy

Use official public APIs, vendor-published ATS boards and feeds, or user-provided material. Follow provider terms and usage limits. Do not bypass login walls, CAPTCHA or bot controls. Scraping and automation of prohibited sources (including LinkedIn, Indeed, Glassdoor, Wellfound and Workday) are out of scope.

Read the [source policy](https://github.com/kereneyal/renaski/blob/main/docs/source-policy.md) before adding an integration. Follow the closest existing fetcher pattern, test its mapper and failure paths, and include a migration when a new source type changes the schema.

### Keep the interface usable and consistent

Review keyboard access, light and dark themes, responsive layout and right-to-left behavior where applicable. Update translations in `src/i18n/catalog/` when you add or change a user-facing string. When new Tailwind utilities require a regenerated stylesheet, run `npm run css` and commit the generated change.

## Tests and validation

Run the relevant checks before requesting review.

```bash
npm run lint:types
npm test
npm run build
npm run exports:audit
npx prisma validate
```

Use the checkout's [development guide](https://github.com/kereneyal/renaski/blob/main/docs/development.md), scripts and workflows for schema validation, route smoke, migration, secret, privacy and dependency checks.

Add a focused unit test for new pure logic. Cover failure paths, and verify changes involving Prisma, I/O or integrations using appropriate disposable test databases, mocks or smoke runs. Test schema changes against both a fresh setup and an upgrade; use a hand-written migration and document any architecture, schema or policy decision in the applicable decision record.

Review new dependencies, installation scripts and bundled licenses. Follow the repository's allowlist policy and include relevant dependency audit results.

Report commands, results, platforms and architectures tested, skipped checks and their reasons. A skipped privacy scan is not a pass; a passing unit suite is not release acceptance.

## Documentation and pull requests

Update user-facing documentation when behavior changes. Distinguish capabilities available in the public release from development implementations and planned work. Do not claim user adoption, quantified improvements or hiring outcomes without supporting evidence.

A useful pull request explains:

- The user problem and intended behavior.
- What changed and what remains out of scope.
- Important trade-offs, data and release implications.
- Tests run, results, and remaining risks.
- Synthetic screenshots or recordings when the interface changes.

Maintainers may request changes, split a proposal or decline a contribution outside the product's direction or maintenance capacity. Implementation completion does not authorize publication, deployment or release distribution.

## Community and licensing

Follow the [code of conduct](./CODE_OF_CONDUCT.md). By contributing, you agree that your contribution may be distributed under the [MIT License](./LICENSE). Keep original attribution and third-party license notices intact, and respect the separate [Renaski branding policy](https://github.com/kereneyal/renaski/blob/main/BRANDING.md).
