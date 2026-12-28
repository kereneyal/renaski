import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  parseMacDmgChecksums,
  renderHomebrewCask,
  renderWinGetInstallerManifest,
} from './package-manifests';

const SAMPLE_SUMS = [
  'a48816a9cc741358bf28fc20958e7fef1643397f8b046f3af7b55bb5fad65ea0  Renaski-2.64.0-arm64.dmg',
  '70f686846eedbc43fda7bda7a23d1dc55d4c7eb45d07efbed8859d27b0b7e856  Renaski-2.64.0-x64.dmg',
].join('\n');

describe('package manager manifests', () => {
  it('parses SHA256SUMS and matches checked-in packaging/homebrew/Casks/renaski.rb', () => {
    const parsed = parseMacDmgChecksums(SAMPLE_SUMS, '2.64.0');
    const rendered = renderHomebrewCask({ version: '2.64.0', ...parsed });
    const caskPath = path.resolve(process.cwd(), 'packaging/homebrew/Casks/renaski.rb');
    const onDisk = fs.readFileSync(caskPath, 'utf8');
    assert.equal(onDisk, rendered);
    assert.equal(onDisk.includes('arch arm: "arm64", intel: "x64"'), true);
    assert.equal(onDisk.includes('Renaski Desktop'), true);
  });

  it('refuses invalid or placeholder WinGet SHA-256 digests', () => {
    assert.throws(() =>
      renderWinGetInstallerManifest({
        version: '2.63.12',
        installerUrl: 'https://github.com/kereneyal/renaski/releases/download/v2.63.12/Renaski-Setup-2.63.12-x64.exe',
        installerSha256: '<PENDING_SHA256>',
      }),
    );

    const yaml = renderWinGetInstallerManifest({
      version: '2.63.12',
      installerUrl: 'https://github.com/kereneyal/renaski/releases/download/v2.63.12/Renaski-Setup-2.63.12-x64.exe',
      installerSha256: 'a'.repeat(64),
    });
    assert.equal(yaml.includes('InstallerType: nullsoft'), true);
    assert.equal(yaml.includes('Microsoft.VCRedist.2015+.x64'), true);
  });
});
