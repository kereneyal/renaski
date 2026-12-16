// The native runtime of the embedded PostgreSQL, checked on its own (ADR 1064, P3-0c).
//
//   RENASKI_PG_NATIVE=<a package's native/ folder, unsigned, as npm installs it> node scripts/pg-native-qa.mjs
//
// 1. every Mach-O file carries the slices it should, and what each one loads is
//    inside the bundle or a system library (no /Library/PostgreSQL, no
//    Homebrew or MacPorts path), through an @rpath the file itself provides;
// 2. a COPY of the bundle, signed ad hoc with the hardened runtime (what P3-M1
//    will do with a real identity), initialises a cluster, starts, answers
//    queries that load the extensions needing its libraries (OpenSSL, libxml2,
//    libuuid, ICU), and stops, natively and, for the x86_64 slices, under
//    Rosetta.
// All in a throwaway folder, loopback only, trust authentication on a cluster
// that holds nothing; nothing is installed and nothing leaves the machine.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';

const NATIVE = path.resolve(process.env.RENASKI_PG_NATIVE ?? '');
if (!fs.existsSync(path.join(NATIVE, 'bin', 'postgres'))) throw new Error('RENASKI_PG_NATIVE must be a package native/ folder');
const REPO = path.resolve(import.meta.dirname, '..', '..');
const { Client } = createRequire(path.join(REPO, 'package.json'))('pg');
const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'renaski-pg-native-'));
const results = [];
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok) });
  process.stdout.write(`${ok ? 'ok  ' : 'FAIL'}  ${name}${ok ? '' : detail ? ` — ${detail}` : ''}\n`);
};

function machOs(root) {
  const out = [];
  const visit = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const f = path.join(dir, e.name);
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) visit(f);
      else if (e.isFile()) {
        const r = spawnSync('lipo', ['-archs', f], { encoding: 'utf8' });
        if (r.status === 0) out.push({ file: f, archs: r.stdout.trim().split(/\s+/).sort() });
      }
    }
  };
  visit(path.join(root, 'bin'));
  visit(path.join(root, 'lib'));
  return out;
}

const SYSTEM = /^(\/usr\/lib\/|\/System\/Library\/)/;
/** Optional PL/Perl extension: EDB's language pack is never installed here, and nothing in the app creates plperl. */
const OPTIONAL = /^\/Library\/edb\/languagepack\//;

/** Asked for by an extension that cannot load without it, and never in the bundle: the contrib xml2 extension needs libxslt, which EDB's archive does not ship. Nothing in Renaski creates that extension. */
const KNOWN_MISSING = new Set(['libxslt.1.dylib']);

function closureProblems(files) {
  const problems = [];
  const missingKnown = new Set();
  const libs = new Set(fs.readdirSync(path.join(NATIVE, 'lib')));
  for (const { file, archs } of files) {
    for (const arch of archs) {
      // The first line of otool's output names the file; a library's own install name follows it and is not a dependency.
      const own = execFileSync('otool', ['-arch', arch, '-D', file], { encoding: 'utf8' }).split('\n')[1]?.trim() || null;
      const deps = execFileSync('otool', ['-arch', arch, '-L', file], { encoding: 'utf8' }).split('\n').slice(1).map((l) => l.trim().split(' ')[0]).filter((d) => d && d !== own);
      const rpaths = execFileSync('otool', ['-arch', arch, '-l', file], { encoding: 'utf8' }).split('\n').flatMap((l, i, all) => (/cmd LC_RPATH/.test(l) ? [all[i + 2]?.trim().split(' ')[1]] : [])).filter(Boolean);
      for (const dep of deps) {
        if (SYSTEM.test(dep) || OPTIONAL.test(dep)) continue;
        if (dep.startsWith('@rpath/')) {
          const name = dep.slice(7);
          if (KNOWN_MISSING.has(name) && !libs.has(name)) {
            missingKnown.add(`${path.relative(NATIVE, file)} -> ${name}`);
            continue;
          }
          const fromRpath = rpaths.some((r) => fs.existsSync(path.resolve(path.dirname(file), r.replace('@loader_path', '.').replace('@executable_path', '.'), name)));
          if (!(libs.has(name) && fromRpath)) problems.push(`${path.relative(NATIVE, file)} (${arch}): ${dep} does not resolve inside the bundle`);
        } else if (dep.startsWith('@loader_path/')) {
          if (!fs.existsSync(path.resolve(path.dirname(file), dep.slice(13)))) problems.push(`${path.relative(NATIVE, file)} (${arch}): ${dep} does not exist`);
        } else problems.push(`${path.relative(NATIVE, file)} (${arch}): loads ${dep}`);
      }
    }
  }
  for (const k of [...missingKnown].sort()) process.stdout.write(`      known and tolerated: ${k} (the bundle never held it; the extension cannot be created and nothing creates it)\n`);
  return problems;
}

async function runCluster(root, prefix, label) {
  const bin = (n) => path.join(root, 'bin', n);
  const data = path.join(sandbox, `${label}-data`);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { PATH: '/usr/bin:/bin', HOME: sandbox, TMPDIR: sandbox, LANG: 'C' };
  const run = (args, extra = {}) => (prefix.length ? spawnSync(prefix[0], [...prefix.slice(1), ...args], { env, encoding: 'utf8', ...extra }) : spawnSync(args[0], args.slice(1), { env, encoding: 'utf8', ...extra }));
  const init = run([bin('initdb'), `--pgdata=${data}`, '--auth=trust', '--username=qa', '--encoding=UTF8', '--locale=C.UTF-8']);
  check(`${label}: initdb makes a cluster`, init.status === 0, (init.stderr || '').slice(-200));
  if (init.status !== 0) return;
  fs.appendFileSync(path.join(data, 'postgresql.conf'), "\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = ''\ntimezone = 'UTC'\n");
  const start = run([bin('pg_ctl'), 'start', '-w', '-t', '60', '-D', data, '-l', path.join(sandbox, `${label}.log`), '-o', `-p ${port}`]);
  check(`${label}: the server starts`, start.status === 0, (start.stderr || fs.existsSync(path.join(sandbox, `${label}.log`)) ? fs.readFileSync(path.join(sandbox, `${label}.log`), 'utf8') : '').slice(-300));
  if (start.status !== 0) return;
  try {
    const c = new Client({ host: '127.0.0.1', port, user: 'qa', database: 'postgres' });
    await c.connect();
    const v = (await c.query('select version() as v')).rows[0].v;
    check(`${label}: it answers, and says its version`, /PostgreSQL 16\.\d+/.test(v), v);
    const q = async (name, sql) => {
      try {
        await c.query(sql);
        check(`${label}: ${name}`, true);
      } catch (err) {
        check(`${label}: ${name}`, false, String(err.message).slice(0, 160));
      }
    };
    await q('pgcrypto loads (OpenSSL)', "create extension pgcrypto; select digest('x','sha256'), gen_random_bytes(8)");
    await q('uuid-ossp loads (libuuid)', 'create extension "uuid-ossp"; select uuid_generate_v4()');
    await q('xml works (libxml2)', "select xmlparse(document '<a><b>1</b></a>'), (xpath('/a/b/text()', '<a><b>1</b></a>'::xml))[1]");
    await q('ICU collation works', "select 'a' collate \"und-x-icu\" < 'B' collate \"und-x-icu\"");
    await q('amcheck, pg_trgm and btree_gin load', 'create extension amcheck; create extension pg_trgm; create extension btree_gin');
    await q('a table, an index and a trigram search', "create table t(id serial primary key, s text); insert into t(s) select 'row ' || g from generate_series(1,5000) g; create index on t using gin (s gin_trgm_ops); select count(*) from t where s like '%row 49%'");
    await q('an index passes amcheck', "select bt_index_parent_check('t_pkey'::regclass, true, true)");
    await c.end();
  } finally {
    run([bin('pg_ctl'), 'stop', '-w', '-t', '60', '-D', data, '-m', 'fast']);
  }
  check(`${label}: the server stops and leaves no postmaster.pid`, !fs.existsSync(path.join(data, 'postmaster.pid')));
}

async function main() {
  const files = machOs(NATIVE);
  check(`every one of the ${files.length} Mach-O files carries arm64 and x86_64 and nothing else`, files.every((f) => f.archs.join() === 'arm64,x86_64'), files.filter((f) => f.archs.join() !== 'arm64,x86_64').slice(0, 3).map((f) => path.relative(NATIVE, f.file)).join(', '));
  const problems = closureProblems(files);
  check(`every dependency of every file is inside the bundle or a system library, through an @rpath the file has (${problems.length} problems)`, problems.length === 0, problems.slice(0, 3).join(' | '));
  const plperl = files.filter((f) => /plperl/.test(f.file)).length;
  process.stdout.write(`      ${plperl} extension file(s) refer to EDB's PL/Perl language pack, which is never installed: they cannot load, and nothing creates plperl\n`);

  // Three signings of a copy. Library validation is the hardened runtime's rule that a program may load only
  // libraries signed with its own Team ID (or Apple's); ad hoc signatures carry no Team ID, so it cannot be
  // satisfied without a real identity: that is information for P3-M1, not a pass or a failure of the bundle.
  const entitlements = path.join(sandbox, 'no-library-validation.plist');
  fs.writeFileSync(entitlements, '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>com.apple.security.cs.disable-library-validation</key><true/></dict></plist>\n');
  const variants = [
    { id: 'plain', label: 'ad hoc, no hardened runtime (what the local build ships today)', runtime: false, entitlements: false, mustWork: true },
    { id: 'hardened-novalidation', label: 'ad hoc, hardened runtime, library validation off for the programs', runtime: true, entitlements: true, mustWork: true },
    { id: 'hardened-strict', label: 'ad hoc, hardened runtime, library validation on', runtime: true, entitlements: false, mustWork: false },
  ];
  for (const v of variants) {
    const copy = path.join(sandbox, `native-${v.id}`);
    execFileSync('ditto', [NATIVE, copy]);
    const files = machOs(copy).map((f) => f.file).sort((x, y) => (/\/bin\//.test(x) ? 1 : 0) - (/\/bin\//.test(y) ? 1 : 0));
    for (const f of files) {
      const args = ['--force', '--sign', '-', '--timestamp=none'];
      if (v.runtime) args.push('-o', 'runtime');
      if (v.entitlements && /\/bin\//.test(f)) args.push('--entitlements', entitlements);
      execFileSync('codesign', [...args, f], { stdio: ['ignore', 'ignore', 'pipe'] });
    }
    const info = spawnSync('codesign', ['-dv', path.join(copy, 'bin', 'postgres')], { encoding: 'utf8' }).stderr;
    check(`${v.label}: ${files.length} files signed (flags ${/flags=([^\s]+)/.exec(info)?.[1] ?? '?'})`, v.runtime ? /runtime/.test(info) : !/runtime/.test(info), info);
    if (v.mustWork) {
      await runCluster(copy, [], `${v.id}, native`);
      if (process.arch === 'arm64') await runCluster(copy, ['arch', '-x86_64'], `${v.id}, x86_64 slices under Rosetta`);
    } else {
      const probe = spawnSync(path.join(copy, 'bin', 'initdb'), ['--version'], { encoding: 'utf8' });
      const refused = probe.status !== 0 && /different Team IDs/.test(probe.stderr);
      process.stdout.write(`      information: with library validation on and only ad hoc signatures, the programs ${refused ? 'are REFUSED their own libraries ("different Team IDs"): every file must be signed with one real identity, or the programs need the disable-library-validation entitlement' : 'start'}\n`);
    }
  }
}

main()
  .catch((err) => check(`the run reached its end (${String(err?.message ?? err).split('\n')[0]})`, false))
  .finally(() => {
    fs.rmSync(sandbox, { recursive: true, force: true });
    const failed = results.filter((r) => !r.ok).length;
    process.stdout.write(`\n${results.length - failed}/${results.length} checks held.\n`);
    process.exit(failed === 0 ? 0 : 1);
  });
