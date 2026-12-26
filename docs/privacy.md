# Privacy

## The short version

Renaski keeps its main working database on your computer by default and binds the dashboard to the local machine. It does not mean that every feature is offline. Data leaves your computer when you configure and use a service that needs it, such as an AI provider, a job source, a notification channel, or another integration.

The practical rule is: local by default, external by your explicit configuration or action.

## Data stored locally

Depending on the features you use, the local database may contain:

- career profile information and resumes;
- jobs, companies, contacts, and application stages;
- achievements, evidence, gaps, and interview stories;
- interview notes, transcripts, follow-ups, and tasks;
- generated drafts and AI usage records;
- configuration for enabled sources and integrations.

The default source installation uses a built-in PostgreSQL database in the Renaski data folder. The dashboard binds to `127.0.0.1` unless you change its configuration.

## When data may leave your computer

| Feature | Possible recipient | Data involved |
| --- | --- | --- |
| Job discovery | Public job sites and supported ATS providers | Search and retrieval requests, source identifiers, and normal network metadata |
| Hosted AI | The provider you configure | The prompt and task context required for the requested analysis or draft |
| CLI-based AI | The service connected to the installed CLI | Task content sent under that service's account and terms |
| Local AI | A server you operate | Task content sent to that configured local or network address |
| Notifications | Telegram, Discord, or another configured channel | The notification content and channel identifiers |
| Optional integrations | The service you connect | Only the data needed for the requested integration, subject to its implementation |

Provider terms, retention, and training policies are controlled by those providers. Review them before sending sensitive career information.

## AI controls

AI is optional and is not enabled automatically on a new installation. Renaski supports deterministic workflows that do not require a per-listing model call. A deeper AI evaluation is a separate action.

AI output remains a draft or analysis. It cannot turn a target, proposal, or unsupported statement into verified career evidence. Review generated content before using it in an application or interview.

## Product-health measurement

This source includes consent-gated local product-health measurement and feedback. External telemetry delivery is disabled; the current transport is synthetic only. No external analytics service receives these events from this snapshot.

## Local employer spellings

Interview debriefs can use alternative employer spellings from an optional `employer-aliases.json` file in the local Renaski data folder. The format is an object mapping employer keys to arrays of alternative spellings. New installations start without aliases; the file is not part of the public source. Keep it private.

## Secrets

API keys and tokens can come from environment variables or the configured secret-storage path. macOS can use Keychain. The current Windows and Linux fallback is an owner-only local file, not an operating-system credential vault. Some settings may also be stored locally in the database, depending on configuration. The interface should display only a masked value, but a database, secret file, or unencrypted export may still be sensitive.

Do not commit `.env`, secret files, database files, exports, backups, or recovery codes.

## Backups, exports, and deletion

Renaski can create encrypted backups. The recovery code is required to restore them on another machine, so store it in a password manager. A readable data export is not encrypted and should be protected like the original database.

The product includes data export and erase operations. Deleting the repository folder alone does not delete the separate Renaski data folder. Deleting an account at an external provider also remains a separate action.

## Logs and diagnostics

Logs may contain operational details. They should not intentionally contain resume text, interview transcripts, secrets, or private scan terms. Inspect logs and diagnostic files before sharing them.

## Public examples and demos

Public documentation, screenshots, fixtures, videos, and demo data must use synthetic people, employers, achievements, salaries, contacts, and transcripts. Do not report a privacy issue using real career data.

## Limits of the local-first model

Local storage reduces unnecessary central collection. It does not protect a compromised computer, an exposed dashboard, a copied export, a leaked recovery code, or data sent to a provider you configured. The user remains responsible for device security and for choosing external services.

## Questions and reports

Use the private vulnerability-reporting process described in [Security](../SECURITY.md) for suspected exposure. Do not open a public issue containing personal data or credentials.
