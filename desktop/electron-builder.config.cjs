// electron-builder's configuration for the local macOS build (ADR 1064, P1-4).
// `npm run desktop:build` (at the repository root) runs it; read it there.
//
// What it packs is decided before it runs: the build stages exactly the
// allowlisted files (src/packaging/allowlist.ts) into one folder and hands it
// over as `directories.app`; this file adds no file of its own to that
// payload except the licence texts of what the app bundles. The result is an
// .app with its files as plain files (asar off), signed ad hoc by the build.
// Nothing here signs for distribution, notarizes or publishes.
'use strict';

const path = require('node:path');
const identity = require('./identity.json');

/** The folder holding the Electron build to use (the arch's own), or '' to let electron-builder fetch it. */
const electronDist = process.env.RENASKI_ELECTRON_DIST || undefined;

module.exports = {
  // The permanent identifier the owner approved (desktop/identity.json, status final). The data folders and the
  // Keychain services are not derived from it, so it changed nothing an installed app keeps.
  appId: identity.appId,
  productName: identity.productName,
  // The holders the repository's LICENSE names: the upstream author (ApplyPack) and this fork's.
  copyright: 'Copyright © 2026 Nazar Boyko; Copyright © 2026 kereneyal and Renaski contributors. MIT licence.',
  electronVersion: '45.6.1',
  ...(electronDist && { electronDist }),
  // The files stay files: Prisma's engines, Postgres and the dashboard's browser modules are read from disk.
  asar: false,
  // Nothing is compiled or installed on this machine: the build installed what it needs, per architecture.
  npmRebuild: false,
  buildDependenciesFromSource: false,
  nodeGypRebuild: false,
  // The staged folder is the whole payload, its node_modules included; no pattern drops or adds anything.
  files: ['**/*'],
  extraResources: [
    { from: path.join(__dirname, 'node_modules', 'electron', 'dist', 'LICENSE'), to: 'licenses/LICENSE.electron.txt' },
    { from: path.join(__dirname, 'node_modules', 'electron', 'dist', 'LICENSES.chromium.html'), to: 'licenses/LICENSES.chromium.html' },
  ],
  mac: {
    target: [{ target: 'dir' }],
    category: 'public.app-category.productivity',
    // Signing is done by the build, ad hoc, after every native file is in place; see desktop-build.ts.
    identity: null,
    hardenedRuntime: false,
    gatekeeperAssess: false,
    minimumSystemVersion: '12.0',
    // Renaski's own icon (desktop/icon/icon.json binds it by digest; the build refuses another one, and never ships the stock icon).
    icon: path.join(__dirname, 'icon', 'Renaski.icns'),
    // The Info.plist says nothing the app does not do: no usage descriptions for devices it never opens.
    extendInfo: { LSApplicationCategoryType: 'public.app-category.productivity' },
  },
  // No auto-update, no publishing: nothing is uploaded from here.
  publish: null,
};
