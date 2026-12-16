# Product principles

## Keep the search connected

Discovery, application tracking, career evidence, and interview preparation belong to one workflow. A saved role should retain its source, fit reasoning, supporting evidence, documents, interviews, and next actions.

## Explain recommendations

Renaski should show why a role appears relevant, which requirements have support, what may be missing, and where the information came from. A score without its reasoning is not enough for a career decision.

## Treat career claims as evidence

Achievements, targets, proposals, contextual experience, and gaps are different kinds of information. User review and evidence type are separate. AI wording cannot promote an unsupported statement into a verified achievement.

## Use deterministic code where repeatability matters

Filtering, location rules, provenance, duplicate handling, state transitions, and safety checks should be deterministic where practical. AI is useful for interpretation and drafting, but it should not replace rules that need predictable behavior.

## Make consequential actions explicit

Sending an application, changing evidence, contacting an external service, and deleting data have real consequences. The user should see what will happen and make the final decision. Assisted Apply currently prepares a packet and stops before submission.

## Start local and describe every boundary

The working database and dashboard are local by default. Documentation must still identify every feature that can contact an external service and what it may send. "Local-first" is an architectural default, not a promise that no data leaves the machine.

## Prefer reversible progress

Drafts, review states, provenance, backups, idempotent handoffs, and audit records make mistakes easier to find and correct. Uncertain duplicates should be flagged instead of silently merged.

## Separate implementation from readiness

Code completion does not prove user value, operational safety, legal clearance, or release readiness. Renaski distinguishes shipped source, validated behavior, experiments, and plans. Distribution requires separate evidence and owner approval.

## Use AI as leverage with accountable ownership

AI can accelerate research, analysis, writing, implementation, and testing. Product judgment still determines the problem, scope, trade-offs, acceptance criteria, safety boundaries, and evidence required for release.
