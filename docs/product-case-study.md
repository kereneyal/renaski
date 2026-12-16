# Product case study: Renaski

## The 30-second version

Job search is usually spread across job boards, spreadsheets, resumes, notes, AI chats, and interview documents. The information moves between them poorly, so people repeat work and lose the connection between a role, their evidence, and the story they need to tell.

I created Renaski as one local workspace for that journey. It discovers roles, explains fit, manages the application pipeline, organizes reviewed career evidence, and turns that evidence into interview preparation. I used AI to accelerate research, design, implementation, and testing. I kept product judgment, acceptance criteria, privacy boundaries, and release decisions under explicit human ownership.

## The problem

A job seeker has to answer the same question in several forms: Is this role worth pursuing, what proves I can do it, how should I position my experience, and which examples should I use in the interview?

The inputs are fragmented. Job descriptions sit in one place, resumes in another, achievements live in old documents or memory, and interview preparation starts again for each role. AI can make that fragmentation faster by producing more text, but speed does not solve weak evidence or unclear decisions.

I saw an opportunity to build a continuous system around the user's actual experience.

## Who it is for

Renaski is designed for experienced professionals running a serious job search, especially people managing several role types, companies, applications, and interview processes at the same time.

The public project also serves three secondary audiences:

- product and engineering leaders evaluating the decisions behind the system;
- contributors who want to understand the architecture and working boundaries;
- security and privacy reviewers who need a clear account of data flows and release controls.

## Product vision

**Your career search. One private workspace.**

The product connects five jobs:

1. Discover relevant opportunities.
2. Understand the fit and the uncertainty.
3. Manage the application process.
4. Build a reviewed base of career evidence.
5. Prepare and practise interview stories grounded in that evidence.

Renaski is not positioned as an AI that finds a job for the user. Its value is continuity: the reasoning, decisions, evidence, and preparation stay connected as the search progresses.

## Discovery and assumptions

The first version started from a personal workflow, so I treated several assumptions as risks rather than facts:

- users would prefer one connected workspace over several specialized tools;
- explained fit would be more useful than an unexplained score;
- people would invest time in reviewing career evidence if it could be reused across applications and interviews;
- local storage and explicit external actions would matter for sensitive career data;
- AI would be useful only when its output stayed reviewable and traceable.

The project does not yet have evidence of public adoption, conversion, retention, or job-search outcomes. Current claims are limited to implemented behavior, test evidence, and owner-run validation.

## Product principles

The product strategy follows a small set of rules:

- Keep the journey connected.
- Explain recommendations and uncertainty.
- Treat career claims as evidence with a review state.
- Use deterministic rules where repeatability matters.
- Require explicit action for consequential or external steps.
- Start local and describe every network boundary.
- Separate implementation, validation, and release readiness.

These principles shaped the data model, the user flow, and the release process.

## MVP and exclusions

The MVP focused on a complete working loop:

**Discovery → Fit → Pipeline → Evidence → Interview preparation**

It included source ingestion, filtering, application tracking, Career Master, resume support, interview stories, and local operation.

Several ideas were deliberately excluded or constrained:

- no automatic job submission;
- no claim that AI can verify a career achievement;
- no hidden scraping of unsupported platforms;
- no external action without a clear user decision;
- no signed public desktop download before its own legal, security, and release evidence is complete.

## How the product evolved

### From job feed to working system

The early product could collect and classify jobs. It became more useful when discovery, decisions, applications, contacts, interviews, and follow-ups shared one workflow.

### From resume text to Career Master

A resume is a compressed output, not the full record of a career. Career Master created a reusable layer for roles, projects, achievements, supporting facts, and review status. That layer now supports fit analysis, resume work, and interview preparation.

### From a score to explained fit

Renaski separates deterministic checks, AI-assisted interpretation, evidence, blockers, and missing information. The user sees why the system reached a conclusion and can disagree with it.

### From source catalog to controlled Job Discovery

Job Discovery added reusable profiles, title and location rules, source provenance, duplicate handling, per-profile review states, partial-failure reporting, and an idempotent handoff into the main pipeline.

A later activation issue showed why source creation and source execution needed a harder boundary. The corrected design runs only explicitly activated sources. Catalog imports remain a separate, confirmed action.

### From interview notes to reusable stories

The interview workflow links role requirements to reviewed career evidence, builds focused story packs, supports different answer lengths, and keeps practice separate from factual approval.

### From development build to governed release work

Desktop work introduced architecture checks, SBOM and license controls, privacy scanning with owner-managed terms, artifact-bound evidence, corresponding-source handling, signing-envelope comparisons, and fail-closed release stages. The packaged app moved to codec-free FFmpeg, and the LGPL decision was recorded as an owner attestation for exact dependency versions.

These controls found real problems, including an identifier mismatch that blocked a prepared build and a privacy false positive caused by an approved rights notice. Both were fixed and rerun rather than waived. A later FFmpeg replacement experiment also preserved a platform difference as a failed check instead of changing the test to produce a pass.

## Decisions and trade-offs

### Deterministic discovery before AI evaluation

Location, title, source state, duplicate handling, and other hard filters run before AI interpretation. This reduces cost and makes routine decisions reproducible.

### Provenance instead of silent merging

When the same role appears through more than one source, Renaski keeps enough provenance to explain where it came from and why it was treated as the same opportunity.

### Evidence levels instead of fluent certainty

Career facts can be confirmed, user-confirmed, inferred, draft, or unsupported. AI-generated text cannot silently promote itself into verified experience.

### Local first with honest network boundaries

The workspace and primary database are local. Optional AI engines, job sources, Gmail read-only access, SpeakApp, and notification channels can send or retrieve data over the network. The product documents those boundaries instead of using "local" as an absolute claim.

### Source publication and binary distribution as separate decisions

Publishing source does not prove that a packaged desktop application is legally cleared, signed, notarized, tested on clean systems, or ready to distribute. Renaski uses separate evidence and approvals for those states.

## Execution and governance

I organized the work through staged milestones, small pull requests, acceptance criteria, ADRs, automated tests, owner decisions, and explicit stop conditions.

The repository includes type checks, migrations, route smoke tests, backup and restore drills, dependency and secret scanning, SBOM generation, packaging checks, architecture validation, privacy scans, and desktop release gates.

An FFmpeg replacement experiment has one failed check on x64 and is not part of the shipped baseline.

The next release-candidate work exposed three more defects. The signed app carried the QA channel, the drill followed macOS into the owner's real profile folder, and the installed app still showed the legacy icon. Those were corrected with release-channel enforcement, a synthetic profile home, and a re-attested Quantum Sphinx icon. That sequence shows the operating model in practice: measured failures changed the product and its controls.

## Privacy and security by design

Privacy and security decisions are part of the product model:

- the dashboard binds to loopback by default;
- the primary database runs locally;
- AI engines are user-configured;
- external actions remain explicit;
- transcripts and job descriptions are treated as untrusted input;
- backups are encrypted;
- secrets, packages, dependencies, and release artifacts have dedicated checks;
- public examples and demo assets must use synthetic data.

The current Windows and Linux secret-store fallback is a local owner-only file, not an operating-system credential vault. That limitation remains visible in the documentation.

## What is proven

At the inspected baseline:

- the connected product workflow exists in source;
- Job Discovery supports explicit activation, provenance, partial failures, review states, and pipeline handoff;
- Career Master and interview-story workflows preserve review and evidence states;
- the source application is exercised by CI on Ubuntu x64, macOS Apple silicon, and Windows x64 at inspected commits;
- the application shell includes responsive navigation, RTL handling, reduced-motion behavior, accessibility checks, and multilingual catalogs;
- the desktop pipeline can prepare architecture-specific artifacts, bind evidence to exact inputs and run an explicit Developer ID release-candidate signing path;
- the release tooling fails closed when required evidence does not match.

The project does not yet prove public adoption, job-search outcomes or production readiness. The v2.63.12 macOS images are signed, notarized and stapled. The arm64 image passed a clean-account installation check, and the x64 image ran on physical Intel hardware. They are published as the [v2.63.12 release](https://github.com/kereneyal/renaski/releases/tag/v2.63.12).

## What failed and what I learned

- A controlled discovery run exposed the cost of mixing catalog availability with source activation. The product now requires explicit source activation.
- A real prepared build failed because two internal components disagreed on the identity format for FFmpeg. The refusal was correct; the integration test was incomplete.
- A privacy scan correctly found a personal term inside an approved rights notice. The fix allowed only the exact approved line at exact package paths instead of weakening the scanner.
- An x64 signing experiment behaved differently from the earlier arm64 observation. The result stayed failed and the platform difference remained documented.
- A signed release candidate exposed the wrong application channel. The build now writes and verifies the release channel before signing.
- The first signed-app drill created a profile under the owner's real application-data folder. The drill now takes its profile from an isolated synthetic home.
- The installed candidate showed the legacy icon beside the new product identity. The desktop icon now uses the approved Quantum Sphinx symbol and has a new digest-bound rights record.
- The artifact-set tool originally selected the measured unstapled DMGs. It now binds the final stapled images to Apple's acceptance logs and the signed-image evidence.
- Long documentation can create the appearance of readiness. Public claims now require a direct link to code, tests, owner evidence, or a clearly marked plan.

## My role and contribution

I identified the problem, defined the product direction, set the priorities, and shaped the operating principles. I made the product and release decisions, reviewed trade-offs, set acceptance criteria, and decided what evidence was required before a capability could be described as shipped, validated, or ready.

I used AI coding and research tools as an implementation multiplier. They helped explore options, write and review code, generate tests, and produce documentation. I did not treat their output as self-validating. The work stayed governed through review, measured evidence, explicit owner decisions, and fail-closed checks.

My contribution is the product system and the decisions behind it, not a claim that I personally wrote every line of code.

## Product status

| State | Examples |
| --- | --- |
| Shipped in source | Discovery, fit, pipeline, Career Master, resume workflows, interview preparation, backups, multilingual application shell |
| Validated | Selected source startup paths, controlled Job Discovery behavior, backup and restore drills, signed and notarized macOS images, clean-account arm64 install, native Intel x64 install, release-channel and drill-isolation corrections |
| Experimental | FFmpeg replacement work |
| Planned | Authorized macOS publication, public outcome measurement, native Windows desktop package |

## Roadmap

### Now

- complete owner review of license, attribution, brand assets, and public claims.

### Next

- test the clean snapshot on its documented platforms;
- create synthetic screenshots and a short demo;
- check the hardened workflows on a pull request from an external fork.

### Later

- consider a signed macOS download after its separate legal and release gates pass;
- evaluate a native Windows desktop package;
- measure activation, repeat use, decision quality, and interview-preparation value with real users.

## Future success measures

The product needs external evidence before it can claim outcomes. The first useful measures are:

- time from first start to a useful saved role;
- share of recommended roles with an understandable explanation;
- percentage of saved roles connected to reviewed career evidence;
- reuse of Career Master evidence across applications and interviews;
- completion and reuse of interview story packs;
- unresolved privacy, security, and release findings;
- retention across an active job-search period.

## Questions worth asking in an interview

- Why did you choose a connected workspace instead of a narrower AI feature?
- How did the evidence model change the product architecture?
- Where did deterministic rules work better than AI?
- What did the discovery activation failure change?
- Why did you separate source publication from binary release?
- How did you use AI tools without outsourcing product accountability?
