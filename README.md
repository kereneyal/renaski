<h1 align="center">
  <img src="./desktop/icon/Renaski-1024.png" alt="Renaski" width="96" height="96"><br>
  Renaski<br>
  <sub><sup>A career workspace to figure out what’s next and make your next move.</sup></sub>
</h1>

Discover relevant roles, understand your fit, manage applications, and prepare evidence-backed interview stories, all in one local app.

> Renaski is under active development. You can explore and run the source locally. The macOS app for Apple silicon and Intel is in the [v2.63.12 release](https://github.com/kereneyal/renaski/releases/tag/v2.63.12).

## What Renaski helps you do

- Find roles from supported company and ATS sources.
- Understand why a role may fit, where the evidence is strong, and what remains uncertain.
- Move selected roles into a working application pipeline.
- Build a reviewed record of achievements, projects, and career facts.
- Connect job requirements to real evidence from your experience.
- Prepare focused interview stories and practise how to tell them.

Renaski does not apply for jobs on your behalf. It helps you make better decisions and prepare stronger applications while keeping consequential actions under your control.

## One connected journey

```mermaid
flowchart LR
    A[Discover roles] --> B[Understand fit]
    B --> C[Manage the pipeline]
    C --> D[Connect career evidence]
    D --> E[Prepare for interviews]
```

### Discover roles

Create reusable search profiles, review supported sources, and run searches with explicit title, location, seniority, and work-model criteria. Partial source failures stay visible instead of silently turning into an empty result.

### Understand your fit

Renaski separates deterministic checks from AI-assisted analysis. It shows supporting evidence, possible blockers, and missing information instead of reducing the decision to a single unexplained score.

### Manage the process

Save relevant roles to the pipeline, track application stages, organize interviews and contacts, and keep follow-up actions in one place.

### Prepare from evidence

Career Master turns reviewed resumes, notes, achievements, and projects into a reusable evidence base. Drafts and inferred facts stay distinct from information you have confirmed.

### Practise the story

Build role-specific interview packs from reviewed evidence. Prepare short, standard, and deeper versions of the same story, then practise follow-up questions without inventing experience you do not have.

## Why Renaski is different

Most job-search tools solve one step. Renaski connects the work before, during, and after an application.

- Recommendations explain their reasoning.
- Career claims keep their evidence and review status.
- AI assistance is optional, configurable, and reviewable.
- External actions remain explicit.
- Product status distinguishes what is shipped, validated, experimental, and planned.

## Local first, with clear boundaries

Renaski runs on your computer and serves its dashboard on `127.0.0.1` by default. Application data is stored in a local PostgreSQL database, and the project includes encrypted backup and restore workflows.

Some capabilities can connect to external services. These include AI providers, public job sources, Gmail read-only access, SpeakApp, and notification channels. You choose which integrations to configure. Data sent to an external service is governed by that service's terms and privacy practices.

Local first describes where the workspace and primary data live. It does not mean that every optional integration works without a network connection.

See [Privacy](./docs/privacy.md) for the full data-flow summary.

## Current status

| Capability | Status |
| --- | --- |
| Connected discovery, fit, pipeline, evidence, and interview workflow | Shipped in source |
| Source startup on Ubuntu x64, macOS Apple silicon, and Windows x64 | CI validated at inspected baselines |
| Job Discovery profiles, provenance, partial-failure handling, and pipeline handoff | Shipped in source |
| Career Master and evidence-backed interview stories | Shipped in source |
| Quantum Sphinx application shell and desktop icon | Shipped in source; rights remain file-specific |
| Source snapshot | Assembled without private history and scanned for secrets and personal data |
| macOS images for Apple silicon and Intel | Published; signed, notarized and stapled |
| Clean-account installation, relaunch and Keychain isolation | Validated for the arm64 image |
| Native Intel installation and relaunch | Validated for the x64 image on physical Intel hardware |
| Public macOS download | Available: [v2.63.12 release](https://github.com/kereneyal/renaski/releases/tag/v2.63.12) |
| Native Windows or Linux desktop package | Not available |

The two images are covered by a recorded owner legal and security clearance, which is an owner decision and not independent legal advice.

"Shipped in source" means the capability exists in the repository. It does not prove user adoption, business impact, or readiness for binary distribution.

## Quick start

Requirements:

- Node.js 22 or newer.
- npm.
- Git, or a downloaded source archive.
- Docker is optional.

```bash
git clone https://github.com/kereneyal/renaski.git
cd renaski
npm install
npm start
```

Open the local URL printed by the launcher. The default is `http://127.0.0.1:4747`.

AI-assisted capabilities require a supported engine that you configure. The core workspace can start without selecting one.

See [Getting started](./docs/getting-started.md) and [Troubleshooting](./docs/troubleshooting.md) before relying on the project with sensitive career data.

## Platform note

The source application is intended to run on macOS, Windows, and Linux. The packaged desktop application currently targets macOS only. Windows source startup does not mean that a Windows desktop installer exists.

The x64 image was installed and launched on physical Intel Mac hardware. That check covered installation, first launch, quit and relaunch. It does not establish full workflow parity with Apple silicon. The final Linux data-directory migration remains an open publication item.

## Project documentation

- [Product case study](./docs/product-case-study.md)
- [Product principles](./docs/product-principles.md)
- [Getting started](./docs/getting-started.md)
- [FAQ](./docs/faq.md)
- [User guide](./docs/user-guide/)
- [Architecture](./ARCHITECTURE.md)
- [Privacy](./docs/privacy.md)
- [Security](./SECURITY.md)
- [Development](./docs/development.md)
- [Release process](./docs/release-process.md)
- [Architecture decisions](./docs/architecture-decisions.md)
- [Contributing](./CONTRIBUTING.md)
- [Roadmap](./ROADMAP.md)
- [Branding](./BRANDING.md)
- [Third-party notices](./THIRD_PARTY_NOTICES.md)

## Project origin and licensing

Renaski includes work derived from an earlier open-source project. Required copyright and license notices are preserved in [LICENSE](./LICENSE) and [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md). The product story and documentation use the Renaski identity.

The source code is licensed under [MIT](./LICENSE). The Renaski name, the Quantum Sphinx symbol, the wordmarks and the application icon are reserved and are not licensed under MIT; see [BRANDING.md](./BRANDING.md). Source availability does not authorize distribution of a desktop binary.

## Explore the project

Start with the [product case study](./docs/product-case-study.md) to understand the problem, product decisions, trade-offs, and evidence behind Renaski.
