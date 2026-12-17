// The guard of the Windows electron-builder configuration. Only
// src/scripts/desktop-build-win.ts runs that configuration: it writes a proof
// file in its own work folder and names it, with a one-time token, in the
// environment. Without both, loading the configuration fails, so a direct
// `electron-builder --config electron-builder.win.config.cjs` makes nothing.
// The proof also says which stage it is for: an installer only after the
// script has verified the unpacked app, never in the unpacked stage.
'use strict';

const fs = require('node:fs');

const PROOF_ENV = 'RENASKI_WIN_BUILD_PROOF';
const TOKEN_ENV = 'RENASKI_WIN_BUILD_TOKEN';
const FORMAT = 'renaski-win-build/1';
const STAGES = ['unpacked', 'installer'];

const REFUSED = 'This configuration is run by `npm run desktop:build:win` only; run directly, it would package an unverified app.';

/** The stage the build script stands at; throws when the configuration is not run by it. */
function readProof(env, readFile = (file) => fs.readFileSync(file, 'utf8')) {
  const file = env[PROOF_ENV];
  const token = env[TOKEN_ENV];
  if (!file || !token || !/^[0-9a-f]{64}$/.test(token)) throw new Error(REFUSED);
  let proof;
  try {
    proof = JSON.parse(readFile(file));
  } catch {
    throw new Error(REFUSED);
  }
  if (!proof || proof.format !== FORMAT || proof.token !== token || !STAGES.includes(proof.stage)) throw new Error(REFUSED);
  return proof.stage;
}

/** electron-builder's artifactBuildStarted: an installer only at the installer stage, and nothing else ever. */
function checkArtifact(stage, targetName) {
  if (String(targetName).toLowerCase() === 'nsis' && stage === 'installer') return;
  throw new Error(`${targetName} is not made here at the ${stage} stage: an installer comes only after the unpacked app passed verification.`);
}

module.exports = { readProof, checkArtifact, PROOF_ENV, TOKEN_ENV, FORMAT };
