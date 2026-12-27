<div align="center">

<img src="./desktop/icon/Renaski-1024.png" alt="Renaski Quantum Sphinx logo" width="120" height="120">

# Renaski

**Career Navigation System**

*Rise into what's next.*

A private, local-first workspace for finding the right opportunities, building stronger applications and preparing for interviews with evidence from your own career.

[Download for macOS](https://github.com/kereneyal/renaski/releases/tag/v2.64.0) · [Run from source](#run-from-source) · [Explore the user guide](https://github.com/kereneyal/renaski/blob/main/docs/user-guide/README.md)

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Node.js 22+](https://img.shields.io/badge/Node.js-22%2B-339933?logo=node.js&logoColor=white)](https://nodejs.org/)
[![macOS release](https://img.shields.io/badge/macOS-v2.64.0-6639CC)](https://github.com/kereneyal/renaski/releases/tag/v2.64.0)

</div>

## Your experience. Your evidence. Your next move.

A job search often starts with a familiar routine: open several job boards, read descriptions, keep a spreadsheet of applications and update your resume again. When an interview comes along, you have to remember which examples best demonstrate the experience that matters for that particular role.

The work is spread across different tools, and the reasoning behind your decisions is easy to lose.

Renaski connects those steps in one place. It helps you find opportunities worth exploring, understand what a role asks of you, prepare materials grounded in your experience and keep track of what happens next.

You can begin without an AI provider. When you want deeper analysis or help with writing, you choose which AI engine to configure and review what it produces.

## Follow the whole career journey

| What you want to do | How Renaski helps |
| --- | --- |
| Find the right opportunities | Discover jobs from supported sources, narrow them using search profiles and keep the original listing and its provenance. |
| Understand whether a role fits | Review the requirements, your supporting experience, possible blockers and the gaps that still need attention. |
| Build a stronger application | Use your resume and reviewed career evidence to prepare role-specific materials; edit and approve drafts before using them. |
| Prepare for interviews | Turn real achievements into structured stories, adapt them to the role and practise follow-up questions. |
| Stay organized | Track applications, interview rounds, contacts, notes, follow-ups and the next action in one workspace. |

### Find opportunities worth your time

Define the roles, locations and working arrangements you are looking for. Renaski supports 33 kinds of job sources, including company career boards, public job APIs, feeds and aggregators. You can also bring in a posting yourself.

Renaski normalizes postings, handles duplicates and keeps the source visible. Deterministic filtering can narrow a search before you decide whether to request AI analysis. Partial source failures are reported; an unavailable source is different from a search with no results.

### Understand the employer's needs

A job description is a starting point. Recruiter's Perspective uses available information to help you examine likely hiring priorities, the business problem behind the role and the questions different interviewers may ask.

AI-assisted analysis separates explicit requirements, strong inferences and hypotheses. It does not have access to a company's private hiring discussions, and its interpretation is something for you to evaluate.

### Build your Career Master once

Your professional history is scattered across resumes, project notes, performance reviews and years of experience. Career Master gives you a place to organize the parts you want to record: achievements, projects, responsibilities, outcomes and supporting facts.

A reviewed achievement can support several applications and interview stories. A target, proposal or unconfirmed claim stays distinct from an actual result. That distinction matters when an AI engine suggests changes to your resume or helps shape a narrative.

### Tailor applications without rewriting your history

Choose a role, a base resume and relevant career evidence. With a configured AI engine, Renaski can suggest changes to your resume, draft a cover letter and surface qualifications you may need to clarify.

Review the wording, check the evidence behind numbers and decide what to keep. Renaski supports role-specific resume versions and document export, including DOCX where supported. Your original resume remains the starting point.

### Tell the stories that matter

Good interview preparation starts with knowing which experience is relevant. Renaski helps turn reviewed career evidence into structured interview stories, using formats such as STAR, and prepare short, standard or detailed versions for different conversations.

Story packs connect your examples to the role. Practice and review workflows help you clarify your own contribution, explain the outcome and prepare for follow-up questions without inventing achievements.

Optional interview integrations can bring reviewed transcripts into debrief workflows. Transcripts and AI-generated summaries are not automatically verified career evidence.

### Keep your search moving

Use the Today workspace to review priorities and track opportunities through applications, interviews and follow-ups. Save roles and record application stages as they happen.

Renaski can help prepare an application packet. It does not automatically submit applications, contact employers or claim that an application was sent. You make the final decision and take the external action.

## Start without AI. Add it when you need it.

| Work you can do without an AI provider | Work that can use a configured AI engine |
| --- | --- |
| Set up search profiles and supported sources, fetch job postings, apply deterministic filters, review results, track applications, and maintain career records manually. | Deeper fit analysis, interpretation of hiring priorities, AI-assisted resume analysis and tailoring, cover-letter drafts, interview story drafting and coaching. |

Without an AI engine, a posting may be available but unscored. That is not a confirmed fit result. AI-assisted features require a compatible engine and the relevant configuration.

Renaski supports several local and external AI options, including compatible API services, CLI-based engines and local models. Availability, usage limits, cost and data handling depend on the engine you configure. Renaski does not require a Renaski account or subscription to start.

See [AI engines](./docs/ai-engines.md) for compatibility and configuration.

## Private by design

Renaski runs on your computer. The working data lives in a local PostgreSQL database by default, and the dashboard binds to loopback (`127.0.0.1`). Encrypted backup and restore workflows help you protect and recover your workspace.

Some features need a network connection. Job sources, configured AI providers, optional read-only Gmail and interview integrations, and notification services may receive data when you configure and use them. Their own terms, costs, retention and privacy policies apply.

The current public desktop release has no live product analytics transmission. In development, Renaski includes consent-based product health measurement with external transmission disabled. Any future external analytics service will require separate approval and documented privacy controls.

AI-generated material remains subject to your review. External job descriptions, imported documents and transcripts are treated as untrusted input. Renaski's local-first design does not protect a compromised device or remove the need to review what you share with external services.

Read the [privacy guide](https://github.com/kereneyal/renaski/blob/main/docs/privacy.md) and [security policy](./SECURITY.md).

## Get Renaski

### macOS desktop app

The current public release is [v2.64.0](https://github.com/kereneyal/renaski/releases/tag/v2.64.0), for macOS 12 or newer.

| Your Mac | Download |
| --- | --- |
| Apple silicon (M1 or later) | [Renaski-2.64.0-arm64.dmg](https://github.com/kereneyal/renaski/releases/download/v2.64.0/Renaski-2.64.0-arm64.dmg) |
| Intel | [Renaski-2.64.0-x64.dmg](https://github.com/kereneyal/renaski/releases/download/v2.64.0/Renaski-2.64.0-x64.dmg) |

Both images are signed, notarized and stapled. A clean-account installation and relaunch were validated on Apple silicon, and installation, relaunch and an upgrade from v2.63.12 on a physical Intel Mac. These checks do not establish full workflow parity across architectures.

Open the image, drag Renaski into Applications and launch the app, or run `brew install --cask kereneyal/tap/renaski`. To upgrade, quit Renaski and replace the app, or run `brew upgrade --cask renaski`; your data stays in place, and a verified copy is saved before the database is upgraded. Once v2.64.0 has opened your data, going back to v2.63.12 is not supported. Use the [release page](https://github.com/kereneyal/renaski/releases/tag/v2.64.0) to verify checksums and view notices before installing.

### Windows and Linux

Windows desktop packaging is in development and has been exercised in internal Windows 11 testing. There is no public Windows installer available. Linux has no public packaged desktop installer either. You can run the public source on supported source-installation platforms.

### Run from source

Install [Node.js 22 or newer](https://nodejs.org/en/download), npm and Git, or use a downloaded source archive. Docker and a separate PostgreSQL installation are optional.

```bash
git clone https://github.com/kereneyal/renaski.git
cd renaski
npm install
npm start
```

Open the local URL printed by the launcher (normally `http://127.0.0.1:4747`). Start with a search profile; add an AI engine later if you want the AI-assisted workflows.

See [Getting started](https://github.com/kereneyal/renaski/blob/main/docs/getting-started.md), [Installation](./docs/install.md) and [Troubleshooting](https://github.com/kereneyal/renaski/blob/main/docs/troubleshooting.md).

## Release status

Renaski is under active development. The public source, development work and installed desktop release can be at different points in that process.

| Area | Current status |
| --- | --- |
| Core discovery, career evidence, application tracking and interview workflows | Available in public source; some features require a configured AI engine. |
| macOS desktop | Public v2.64.0 for Apple silicon and Intel. |
| Source installation | CI validation recorded for Ubuntu x64, macOS Apple silicon and Windows x64 at the public baseline. |
| Windows desktop | Internal development and testing; public distribution not yet available. |
| First-run improvements and automatic AI scoring controls | In development; not part of the current public desktop release. |
| Consent-based product health measurement | Development implementation; external telemetry transmission is disabled. |

A feature in development is not a promise of availability in the released app. Installation checks are not proof of every workflow working on every platform.

## Explore or contribute

- [Product case study](https://github.com/kereneyal/renaski/blob/main/docs/product-case-study.md) and [product principles](https://github.com/kereneyal/renaski/blob/main/docs/product-principles.md)
- [User guide](https://github.com/kereneyal/renaski/blob/main/docs/user-guide/README.md) and [FAQ](https://github.com/kereneyal/renaski/blob/main/docs/faq.md)
- [Architecture](./ARCHITECTURE.md), [architecture decisions](https://github.com/kereneyal/renaski/blob/main/docs/architecture-decisions.md) and [development guide](https://github.com/kereneyal/renaski/blob/main/docs/development.md)
- [Source policy](https://github.com/kereneyal/renaski/blob/main/docs/source-policy.md) and [roadmap](https://github.com/kereneyal/renaski/blob/main/ROADMAP.md)
- [Contributing](./CONTRIBUTING.md), [code of conduct](./CODE_OF_CONDUCT.md) and [security](./SECURITY.md)
- [Release process](https://github.com/kereneyal/renaski/blob/main/docs/release-process.md)

Find a bug, improve a translation, propose a source integration or share a concrete product problem through [GitHub Issues](https://github.com/kereneyal/renaski/issues). Please use synthetic examples and report security issues privately.

## Project origins and licensing

Renaski builds on the open-source [ApplyPack](https://github.com/applypack/applypack) project. Its original contributors provided a foundation for job sourcing, classification and application workflows. Renaski extends that foundation with its own product direction and evidence-backed career experience.

The source code is distributed under the [MIT License](./LICENSE). Original copyright notices and [third-party notices](./THIRD_PARTY_NOTICES.md) remain in place. Bundled components are subject to their respective licenses.

The Renaski name, Quantum Sphinx symbol, wordmarks and application icon are reserved and are not licensed under MIT. See the [branding policy](https://github.com/kereneyal/renaski/blob/main/BRANDING.md). Source availability does not authorize distribution of an official Renaski-branded desktop release.
