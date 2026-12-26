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
  '58ef6cae8d91ea7ef2e675646c4727edea26d20d6f1c22198fb165499f3a8fa2  Renaski-2.63.12-arm64.dmg',
  'c98dd59e632b836b53cb6f219a46bc090962de00a5a87f3ac0a81b70f85db26a  Renaski-2.63.12-x64.dmg',
].join('\n');

describe('package manager manifests', () => {
  it('parses SHA256SUMS and matches checked-in packaging/homebrew/Casks/renaski.rb', () => {
    const parsed = parseMacDmgChecksums(SAMPLE_SUMS, '2.63.12');
    const rendered = renderHomebrewCask({ version: '2.63.12', ...parsed });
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
