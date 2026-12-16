# Roadmap

Updated: 2026-12-16

This roadmap describes product and publication priorities. It is not a release commitment.

## Now

- Complete the owner review of the clean source snapshot before any visibility change.
- Keep the README, case study, installation guide, privacy document, architecture, notices, and governance files reconciled with the source.
- Keep the FFmpeg replacement work out of the source baseline until its failed x64 check is resolved.

## Next

- Test installation from the clean snapshot on macOS Apple silicon, Windows x64, and Ubuntu x64.
- Expand platform acceptance only if the public support claim requires workflows beyond the completed Intel install and relaunch check.
- Verify the Linux data-directory migration and upgrade behavior.
- Run the hardened GitHub Actions workflows on a pull request from an external fork.
- Replace the remaining identifiers of the previous product, such as environment-variable names and the request user agent, with a tested migration.
- Produce synthetic screenshots, a short README GIF, and a 90-150 second demo.
- Validate every screenshot, fixture, log, and document for PII before commit.
- Decide whether the clean source snapshot is ready to become public.

## Later

- Resolve the remaining publication hold and incomplete clean-account scenarios before offering a public macOS download.
- If binary publication is approved, publish both images, corresponding source, notices, SBOMs and manifests as one sealed set.
- Evaluate a native Windows desktop package, installer, credential storage, signing, and QA path.
- Measure activation, repeat use, decision quality, evidence reuse, and interview-preparation value with external users.
- Open broader community programs only when there is capacity to review and support contributions.

## Status definitions

| Status | Meaning |
| --- | --- |
| Shipped in source | Implemented in the repository; does not imply adoption or binary readiness |
| Validated | Tested against named evidence and scope |
| Experimental | Implemented or under review, with unresolved questions or failed checks |
| Planned | Intention only; no implementation claim |

## Measures under consideration

- time from first start to a useful saved role;
- percentage of role recommendations with an understandable explanation;
- percentage of saved roles connected to reviewed career evidence;
- reuse of evidence across resumes and interview preparation;
- story-pack completion and reuse;
- repeat use across an active job-search period;
- unresolved privacy, security, dependency, and release findings.
