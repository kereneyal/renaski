# Governance

## Project model

Renaski currently uses an owner-led governance model. The repository owner sets product direction, approves releases, and has final responsibility for privacy, security, licensing, and publication decisions.

Public source availability does not imply a commitment to accept every contribution, provide a release schedule, or maintain a community program.

## Roles

### Owner

The owner:

- approves product direction and roadmap changes;
- appoints or removes maintainers;
- approves source licensing and asset rights;
- decides whether a source snapshot may become public;
- authorizes signing, notarization, tags, releases, and binary distribution;
- resolves governance disputes.

### Maintainers

Maintainers may review issues and pull requests, merge approved changes, triage security reports, and update documentation within their granted access.

Maintainer status does not automatically authorize a release, visibility change, signing operation, or use of private data.

### Contributors

Contributors propose changes through issues and pull requests. Contribution does not create a maintainer role or guarantee that a change will be accepted.

## Decision process

Routine, reversible changes may be decided through normal review. Decisions with broader impact should record the problem, options, trade-offs, and outcome.

An architecture decision record is appropriate when a change affects:

- data ownership or migration;
- privacy or security boundaries;
- AI authority and evidence handling;
- external services or provider terms;
- release, signing, or distribution;
- a public API or long-lived compatibility promise.

## Merge authority

At least one authorized maintainer must review a pull request before merge. The owner may require additional review for sensitive changes.

No one should merge their own security-sensitive, licensing, release, or destructive migration change without independent review.

## Release authority

Only the owner, or a person explicitly delegated for a named release, may authorize:

- repository visibility changes;
- release tags;
- signed binaries;
- notarization;
- GitHub Releases or package publication;
- public announcements representing the project.

Authorization for one action does not imply authorization for another.

## Security and conduct

Private reports are limited to the people needed to respond. Conduct and security decisions may be documented without publishing sensitive details.

## Changes to governance

Material governance changes require owner approval and a public record in the repository. If the project grows beyond an owner-led model, this document should define maintainer appointment, voting or consensus rules, succession, and conflict resolution before those mechanisms are used.
