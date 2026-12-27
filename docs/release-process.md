# Release process

This document describes governance and controls implemented in source. It does not announce a release.

## Release principles

Renaski separates four decisions:

1. the code is implemented;
2. the behavior is validated;
3. the source snapshot is safe to publish;
4. a platform binary is safe and authorized to distribute.

Passing one decision does not imply the next.

## Source publication

Before making a source repository public:

1. choose the exact commit and tree;
2. scan all content that will be published;
3. confirm that the clean repository contains no private history or stale refs;
4. review GitHub surfaces, workflows, assets, dependencies, licenses, and notices;
5. validate all public documentation against the chosen snapshot;
6. obtain the owner's public-preview approval;
7. change visibility without creating a tag or release;
8. verify the result while signed out.

Any change after a scan invalidates the evidence affected by that change.

## Public-readiness gates

The clean repository stays private until these gates hold:

| Gate | Required evidence |
| --- | --- |
| `public-history-clean` | The public repository contains only the reviewed clean history |
| `public-github-surfaces-clean` | Issues, PRs, actions, artifacts, and settings expose no private material |
| `public-secrets-cleared` | Secret scanning completed and any exposed credential was rotated |
| `public-pii-cleared` | Source, fixtures, documents, metadata, and assets contain no real career data |
| `public-assets-rights` | Rights are recorded for icons, screenshots, fonts, and media |
| `public-license-approved` | The source license and binary distinction are approved |
| `public-dependencies-approved` | Third-party use and notices are reviewed |
| `public-workflows-hardened` | Fork and pull-request workflows do not expose secrets or unsafe runners |
| `public-docs-accurate` | Documentation matches the selected commit |
| `public-owner-preview` | The owner reviewed the complete public view |

## Desktop preparation

The repository implements an offline preparation path for macOS. It builds an unsigned application and measures:

- build integrity;
- native dependency closure;
- SBOM and license checks;
- a local privacy scan using owner-controlled terms.

The prepared evidence is bound to a specific commit, tree, application digest, and ledger. Edited, replayed, simulated, or mismatched evidence is rejected.

Preparation is separate from the release-candidate signing mode. The signing mode uses an explicitly authorized Developer ID identity, verifies the signed application and image, and stops before notarization, stapling, upload or publication. A successful preparation or signing run is not a release.

The pipeline records corresponding-source inputs and can bind LGPL source files to an artifact set. An owner `legal-lgpl` attestation exists for the exact Electron and PostgreSQL versions. It is not a legal opinion. Attestations and their evidence are kept with each release; `desktop/release-gates.json` in this repository lists every attestation gate as open.

A further FFmpeg replacement experiment has one failed x64 check. It is not part of this source or of the release baseline. The packaged application already uses Electron's codec-free FFmpeg.

Release candidates now fail closed unless their packaged manifest names the `release` channel. The signed-app drill takes its profile from an isolated synthetic home and blocks external links. The desktop icon is bound to the approved Quantum Sphinx digest.

The v2.64.0 images for arm64 and x64 are signed, notarized and stapled. The artifact-set tool binds the final stapled images to Apple's accepted submissions and the measured signed images. The arm64 image passed a clean-account install and relaunch check; the x64 image passed native install, relaunch and an upgrade from v2.63.12 on physical Intel hardware.

The images were published on 2026-12-27 as the [v2.64.0 release](https://github.com/kereneyal/renaski/releases/tag/v2.64.0), under an owner authorization for that release only (D-040). The [v2.63.12 release](https://github.com/kereneyal/renaski/releases/tag/v2.63.12), published on 2026-12-16, stays available.

## Binary release

A binary release requires separate legal, security, packaging, signing, notarization, clean-install, upgrade, migration, and architecture-specific QA evidence.

The source license does not by itself authorize redistribution of every bundled binary or asset. Third-party notices and redistribution rights must match the exact package.

## Approval boundaries

Do not sign, notarize, upload, tag, create a GitHub Release, publish a package, or change repository visibility without explicit authorization for that action.

Keep source publication and binary release as separate operations. Do not create a tag or Release during the visibility change.

## After publication

Verify:

- the repository view while signed out;
- the default branch and visible history;
- links, installation commands, and privacy statements;
- Actions behavior for forks and external pull requests;
- absence of unintended artifacts, packages, releases, or caches;
- the vulnerability-reporting path.

Only then should the project be linked from a resume, portfolio, or social profile.
