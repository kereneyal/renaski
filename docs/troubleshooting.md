# Troubleshooting

## Renaski does not start

### `node` or `npm` is not recognized

Install Node.js 22 or newer, close the terminal, and open a new one.

```bash
node --version
npm --version
```

### The Node.js version is too old

Install the current LTS release from [nodejs.org](https://nodejs.org/en/download). Renaski requires Node.js 22 or newer.

### Port 4747 is already in use

Copy `.env.example` to `.env` and choose another local port:

```text
WEB_PORT=4748
```

Restart Renaski and open the new address.

### Renaski says it is already running

Return to the terminal where it is running. If that process no longer exists, run:

```bash
npm run stop
npm start
```

Do not remove lock files until you have confirmed that no Renaski process is running.

## The dashboard does not open

Open `http://127.0.0.1:4747` manually, or use the port configured in `.env`.

Check the terminal for the address Renaski reports. Do not replace `127.0.0.1` with `0.0.0.0` unless you understand the network exposure and have configured authentication.

## The local database does not start

Read the database error in the terminal. Common causes include:

- another Renaski instance using the same data folder;
- insufficient disk space;
- a data folder that is not writable;
- an interrupted upgrade;
- attempting to run PostgreSQL as the root user on Linux.

Do not delete the data folder as a first response. Create a copy or backup before attempting recovery.

## Discovery returns partial failures

A discovery run can succeed for some sources and fail for others. Review the run details:

- `404` or `slug_gone` usually means the employer moved or removed its board;
- `429` means the source rate-limited the request;
- `5xx` usually indicates a provider failure;
- a timeout may be temporary;
- zero jobs does not always prove that a source is valid.

Do not repeatedly retry a known dead source. Disable or correct it only after confirming that another valid source is not being affected.

## A role is missing

Check:

1. the Discovery Profile is active;
2. the title variant is approved;
3. location and workplace filters allow the role;
4. the source completed successfully;
5. the listing was not dismissed or merged as a duplicate;
6. the employer still publishes the role at the recorded source.

An optional AI evaluation does not control whether the deterministic discovery run fetched the listing.

## AI features are unavailable

AI is optional. If you want to use it:

1. open the AI settings;
2. configure or sign in to a supported provider;
3. enable the provider;
4. run its connection test;
5. confirm that the provider is assigned to the required task.

Never paste an API key into a public issue. If a key may have been exposed, rotate it in the provider's console.

## AI output contains an unsupported claim

Do not edit the evidence level merely to accept the output. Correct the draft, add valid evidence, or keep the statement marked as unsupported.

For interview stories, confirm that every number exists in the linked sources and that the action describes your contribution.

## Backup or restore fails

- Confirm that the backup file is complete.
- Use the recovery code for the machine that created it.
- Restore into a compatible Renaski version.
- Stop the normal application and start only the database before restoring.
- Do not share the backup or recovery code in an issue.

Run the verification command before a restore when possible:

```bash
npm run backup -- --verify <file>
```

## What to include in a support report

Include the operating system, architecture, Node.js version, Renaski commit or version, exact command, and redacted error message.

Remove names, resumes, job-search details, transcripts, tokens, local usernames, and machine-specific paths. Use private vulnerability reporting for suspected security or privacy problems.
