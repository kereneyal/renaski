// electron-builder's configuration for the Windows x64 installer. It is the
// Windows build's own (`npm run desktop:build:win`, src/scripts/desktop-build-win.ts);
// the macOS one is electron-builder.config.cjs, and neither reads the other.
//
// The payload is decided before it runs, as on macOS. Nothing here signs or
// publishes. Its default name marks an internal test installer; a release
// candidate (`--release-candidate`) passes the release name instead
// (src/packaging/win-release.ts), and is still unsigned and not publishable.
//
// It refuses to load unless that script runs it (win-build-guard.cjs), and
// makes an installer only at the stage the script reached after verification.
'use strict';

const path = require('node:path');
const identity = require('./identity.json');
const guard = require('./win-build-guard.cjs');

const stage = guard.readProof(process.env);

module.exports = {
  appId: identity.appId,
  productName: identity.productName,
  copyright: 'Copyright © 2026 Nazar Boyko; Copyright © 2026 kereneyal and Renaski contributors. MIT licence.',
  electronVersion: '45.8.2',
  ...(process.env.RENASKI_ELECTRON_DIST && { electronDist: process.env.RENASKI_ELECTRON_DIST }),
  // The files stay files: Postgres and the dashboard's browser modules are read from disk.
  asar: false,
  npmRebuild: false,
  buildDependenciesFromSource: false,
  nodeGypRebuild: false,
  files: ['**/*'],
  win: {
    target: [{ target: 'nsis', arch: ['x64'] }],
    // The approved icon's own pictures, repackaged (src/brand/ico.ts; a test holds it to Renaski.icns).
    icon: path.join(__dirname, 'icon', 'Renaski.ico'),
    requestedExecutionLevel: 'asInvoker',
  },
  nsis: {
    oneClick: true,
    perMachine: false,
    allowElevation: false,
    // The person's data is theirs: an uninstall leaves it. Never turn this on.
    deleteAppDataOnUninstall: false,
    include: path.join(__dirname, 'nsis', 'installer.nsh'),
    // The notice and Microsoft's terms for the runtime files: the person clicks I Agree before anything is installed.
    license: path.join(__dirname, 'nsis', 'license.txt'),
    shortcutName: 'Renaski',
    artifactName: 'Renaski-Setup-${version}-x64-internal-unsigned.${ext}',
    installerLanguages: ['en_US'],
    differentialPackage: false,
  },
  publish: null,
  artifactBuildStarted: (context) => guard.checkArtifact(stage, context.targetPresentableName),
};
