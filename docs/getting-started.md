# Getting started with Renaski

These instructions describe the source-based local installation. For the macOS app, see the [v2.64.0 release](https://github.com/kereneyal/renaski/releases/tag/v2.64.0).

## Before you start

Renaski runs on your computer and opens its dashboard in a browser. The source installation is CI-tested on:

- macOS on Apple silicon;
- Windows on the current GitHub-hosted x64 runner;
- Ubuntu Linux on x64.

The x64 image was installed, launched, quit, launched again and upgraded from v2.63.12 on physical Intel Mac hardware. These images are published as the [v2.64.0 release](https://github.com/kereneyal/renaski/releases/tag/v2.64.0). This is bounded release evidence, not a claim that every workflow has been validated on Intel. Linux arm64 packages exist in the dependency set, but Linux arm64 is not currently a documented or CI-validated public target.

You need Node.js 22 or newer. Node.js 24 LTS is recommended. You do not need to install PostgreSQL, Docker, or an AI provider for the first start.

## Install from source

1. Install Node.js from [nodejs.org](https://nodejs.org/en/download).
2. Open a new terminal and confirm the version:

   ```bash
   node --version
   ```

3. Clone the public repository:

   ```bash
   git clone https://github.com/kereneyal/renaski.git
   cd renaski
   ```

4. Install the dependencies and start Renaski:

   ```bash
   npm install
   npm start
   ```

Renaski creates its local database on the first run, starts the background worker and dashboard, and opens `http://127.0.0.1:4747`.

## Complete the initial setup

The setup flow helps you choose the features you want to use. AI is optional. You can begin without an API key and configure an AI provider later.

Before adding personal information, review [Privacy](privacy.md). Any configured job source, AI provider, notification channel, or integration may create a network connection.

## Everyday commands

| Task | Command |
| --- | --- |
| Start Renaski | `npm start` |
| Stop Renaski | `Ctrl+C` in its terminal, or `npm run stop` |
| Update the source installation | `git pull`, then `npm install` and `npm start` |
| Create an encrypted backup | `npm run backup` |
| Show the backup recovery code | `npm run backup -- --show-key` |

Your working data is stored outside the repository folder, so updating or replacing the source checkout does not normally remove it.

## Where data is stored

| Platform | Default data folder |
| --- | --- |
| macOS | `~/Library/Application Support/Renaski` |
| Windows | `%APPDATA%\Renaski` |
| Linux | The current source uses a legacy internal directory; the public path will be documented after the rename migration is verified |

The Linux directory name is an open item: the rename, its migration and the upgrade behavior have not been verified yet.

## Current distribution status

The repository contains the source application and an embedded database path. Signed and notarized macOS images for arm64 and x64 are in the [v2.64.0 release](https://github.com/kereneyal/renaski/releases/tag/v2.64.0). Native Windows and Linux desktop packages are not available. On those systems, install from source.

## If startup fails

- If `node` or `npm` is not recognized, install Node.js and open a new terminal.
- If port 4747 is busy, copy `.env.example` to `.env` and set `WEB_PORT` to a free port.
- If Renaski reports that it is already running, return to the existing terminal or run `npm run stop`.
- Do not expose the dashboard on a network interface without authentication. The default loopback binding is the safe local configuration.

Do not include resumes, transcripts, credentials, or other personal data in a public issue. Follow [Security](../SECURITY.md) for sensitive reports.
