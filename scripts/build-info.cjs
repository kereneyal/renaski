// Writes dist/build-info.json: which version, commit and moment this build is
// (the About & Updates screen, src/build-info.ts). Run by `npm run build`.
// The commit is read only from a git checkout at this very folder: a desktop
// build compiles a staged copy with no .git, so a packaged app carries no
// commit at all, and nothing about the repository it was built from.
// RENASKI_BUILD_OMIT_COMMIT=1 leaves it out of any other build too.
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));

function git(args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim();
  } catch {
    return null;
  }
}

const own = fs.existsSync(path.join(root, '.git')) && process.env.RENASKI_BUILD_OMIT_COMMIT !== '1';
const commit = own ? git(['rev-parse', 'HEAD']) : null;
const status = commit ? git(['--no-optional-locks', 'status', '--porcelain', '--untracked-files=no']) : null;

const info = {
  version: typeof pkg.version === 'string' ? pkg.version : null,
  commit: commit && /^[0-9a-f]{40}$/.test(commit) ? commit : null,
  dirty: status === null ? null : status.length > 0,
  builtAt: new Date().toISOString(),
};
fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'build-info.json'), `${JSON.stringify(info, null, 2)}\n`);
