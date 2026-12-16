# Development

## Prerequisites

- Node.js 22 or newer;
- npm;
- Git;
- enough local disk space for dependencies and the embedded database.

Docker is optional. The normal development path can use the built-in local database.

## Set up the project

```bash
git clone https://github.com/kereneyal/renaski.git
cd renaski
npm install
npm start
```

The dashboard binds to loopback by default. Keep that setting unless the development task explicitly covers authenticated network access.

## Before changing code

Read the relevant architecture and decision records. Confirm whether the capability is shipped, experimental, or planned. Avoid using live career data for development.

Create synthetic fixtures for:

- people and contacts;
- employers and job listings;
- resumes and achievements;
- compensation;
- transcripts and interview stories.

Never commit `.env`, API keys, tokens, databases, exports, backups, recovery codes, or private privacy-scan terms.

## Quality checks

| Check | Command |
| --- | --- |
| Types | `npm run lint:types` |
| Unit and integration tests | `npm test` |
| Schema | `npx prisma validate` |
| Unused exports | `npm run exports:audit` |
| Secrets | `npm run secrets:scan` |
| Private terms | `npm run privacy:scan` |
| Shipped dependencies | `npm audit --omit=dev` and `npm run sbom` |

The route smoke test and the backup, approval, source and migration drills need a database of their own. `.github/workflows/test.yml` shows how to run them. The type and unit checks need a Git checkout, because some tests read the list of tracked files.

A skipped privacy scan is not a pass. A clean result is valid only when the approved private term set was loaded.

## Database changes

Use migrations for schema changes. Test both a new installation and an upgrade from the previous supported schema. Do not edit a user's database by hand as part of a normal product workflow.

Keep migrations deterministic and forward-moving. Any destructive migration needs an explicit recovery and backup plan.

## AI-related changes

Treat job descriptions, resumes, pasted text, and transcripts as untrusted input.

For each AI feature:

- define what data is sent;
- keep deterministic validation outside the model where practical;
- preserve source provenance;
- require user review for consequential output;
- test failure, timeout, invalid response, and provider fallback behavior;
- prevent model output from changing evidence status by itself.

## Documentation changes

Describe the user's task and outcome before implementation details. Mark features as shipped, validated, experimental, or planned. Do not claim adoption, time savings, or hiring outcomes without approved evidence.

## Pull requests

Keep changes focused. Include:

- the problem and intended behavior;
- important trade-offs;
- tests run and their results;
- data, privacy, security, migration, and release implications;
- screenshots using synthetic data when the interface changes.

Implementation completion does not authorize a release or publication.
