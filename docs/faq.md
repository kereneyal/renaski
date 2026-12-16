# Frequently asked questions

## What is Renaski?

Renaski is a local-first workspace for discovering roles, understanding fit, managing applications, organizing career evidence, and preparing for interviews.

## Is Renaski an AI that applies for jobs for me?

No. AI can assist with analysis, drafting, and practice when you configure it. Renaski keeps application decisions and external actions under user control. Automatic application submission is not implemented.

## Does Renaski require AI?

No. The application can start without an AI provider. Deterministic discovery, pipeline management, and many evidence workflows do not require a per-listing AI call. Features that interpret or generate text need a configured provider or local model.

## Does all my data stay on my computer?

The main database and dashboard are local by default. Data may leave your computer when you use a configured job source, hosted AI provider, CLI service, notification channel, or integration. See [Privacy](privacy.md) for the boundaries.

## Does Renaski work on Windows?

The source installation has been exercised on GitHub-hosted Windows x64 runners at inspected baselines. A native Windows desktop installer is not available.

## Is there a Mac application?

Frozen RC3 images exist for Apple silicon and Intel macOS. They are signed, notarized and stapled. The arm64 image passed a clean-account installation check, and the x64 image was installed and launched on a physical Intel Mac. RC3 is technically validated but has not yet been publicly released. There is no approved public download. Use the source installation for the public preview.

## Where is my data stored?

Renaski stores working data in a platform-specific application-data folder outside the source checkout. The final Linux public path remains an open rename and migration item.

## Can Renaski find every job?

No. It checks supported public sources and the sources you configure. Coverage depends on employer boards, provider availability, profile filters, and source health. Renaski does not claim complete market coverage.

## Does a fit result mean I should apply?

No. It is decision support. Review the explanation, original listing, missing information, and your career direction.

## What is the difference between deterministic fit and AI evaluation?

The deterministic layer applies repeatable rules such as title, location, provenance, and configured filters. A deeper AI evaluation interprets the role and evidence after an explicit request. The two results remain distinguishable.

## Can AI verify my achievements?

No. AI may suggest wording or identify possible evidence, but it cannot promote a target, proposal, or unsupported claim into a verified achievement.

## Does Assisted Apply submit an application?

No. The current foundation prepares material for review and stops before external submission.

## Can I import real resumes and transcripts?

The local product is designed to work with career information, but you should understand the configured data flows first. Public demos, bug reports, fixtures, and documentation must use synthetic data.

## How do backups work?

Renaski can create encrypted backups. Store the recovery code separately. Readable exports are not encrypted and require the same care as the database.

## Is the project production-ready?

The connected workflow is implemented in source and remains under active development. Source publication, signed downloads, and measured user outcomes are separate readiness milestones.

## Is Renaski open source?

The source code is licensed under MIT; see [LICENSE](../LICENSE) and the [third-party notices](../THIRD_PARTY_NOTICES.md). The Renaski name and brand assets are reserved; see [Branding](../BRANDING.md). Source availability does not automatically grant permission to redistribute every binary component.

## How can I contribute?

See [Contributing](../CONTRIBUTING.md). Do not use real personal data in issues, examples, tests, or pull requests.
