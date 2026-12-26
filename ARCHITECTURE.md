# Architecture

Renaski is a local-first TypeScript application with a web dashboard, a background worker, and PostgreSQL. The source installation starts a built-in database, then the worker and dashboard. The macOS desktop application wraps the same launcher. Windows desktop packaging is in internal validation; it is not a public installer release.

The current application shell adds responsive desktop and mobile navigation, locale-aware direction, reduced-motion behavior, and multilingual catalogs. These UI capabilities are part of the source architecture; brand-asset rights remain controlled per file.

```mermaid
flowchart TD
    U["User"] --> W["Local dashboard"]
    W --> D[("PostgreSQL")]
    B["Background worker"] --> D
    W --> E["Configured external services"]
    B --> E
```

External services include supported job sources, configured AI providers or local models, and optional notifications or integrations. Discovery can store unscored jobs without an AI provider. Starter-pack previews use catalog entries without making network requests.

## Product domains

| Domain | Responsibility |
| --- | --- |
| Discovery | Profiles, source runs, listings, provenance, deterministic fit, optional deep evaluation |
| Pipeline | Opportunities, stages, contacts, tasks, documents, interviews, and follow-ups |
| Career Master | Reviewed roles, achievements, evidence types, targets, proposals, and gaps |
| Application material | Resume comparison, evidence-backed tailoring, drafts, and exports |
| Interview preparation | Stories, packs, practice, debriefs, and follow-ups |
| Platform | Settings, audit events, secrets, backups, migrations, notices, and release controls |

## Boundaries

- The dashboard binds to loopback by default.
- External services receive data only when their configured feature uses them.
- Models may interpret and draft, but cannot verify career evidence by themselves.
- Saving and preparing an application are internal actions; submission is not implemented.
- Source readiness, package preparation, release-candidate signing, notarization, and publication are separate decisions.
- Corresponding-source archives, unsigned applications, disk images, and reports belong to one bound artifact set when a desktop candidate is prepared.
- The release-candidate signing path is explicit and stops before notarization, upload and publication. Draft replacement experiments remain outside the public baseline.
- A release payload must identify itself as the `release` channel. Signed-app drills use an isolated synthetic home instead of the owner's application profile.

Test database tooling verifies a disposable database on the server and isolates test network access; it is not part of the desktop runtime. Consent-gated product-health measurement uses a local outbox and synthetic transport only. No external telemetry transport is enabled in this snapshot.

Schema changes use migrations. Encrypted backups omit channel secrets. Readable exports remain sensitive. Source startup has been CI-tested on Ubuntu x64, macOS Apple silicon, and Windows x64 at inspected baselines. The exact RC3 x64 image was installed and relaunched on physical Intel Mac hardware. Linux arm64 is not currently a validated public target. Public desktop binaries currently target macOS only.
