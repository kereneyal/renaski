import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/*
 * A small invented application, built with clang (ADR 1064, P3-M1a and b1): one
 * program and one library it loads through @rpath, in the shape of an .app. It is
 * what the signing self-test attacks and what the release dry run moves through
 * the pipeline. Synthetic: it contains nothing of the product. Unsigned apart
 * from the linker's own ad hoc stamp.
 */

export function makeFixtureApp(dir: string, name = 'Fixture.app'): string {
  const src = path.join(dir, 'src');
  fs.mkdirSync(src, { recursive: true });
  const sh = (cmd: string, args: string[]): void => void execFileSync(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] });
  fs.writeFileSync(path.join(src, 'l.c'), 'int libfn(void){return 7;}\n');
  fs.writeFileSync(path.join(src, 'p.c'), '#include <stdio.h>\nint libfn(void);\nint main(void){printf("%d\\n",libfn());return 0;}\n');
  sh('clang', ['-dynamiclib', '-o', path.join(src, 'libx.dylib'), path.join(src, 'l.c'), '-install_name', '@rpath/libx.dylib']);
  sh('clang', ['-o', path.join(src, 'Renaski'), path.join(src, 'p.c'), `-L${src}`, '-lx', '-Wl,-rpath,@executable_path/../Frameworks']);
  const app = path.join(dir, name);
  fs.mkdirSync(path.join(app, 'Contents', 'MacOS'), { recursive: true });
  fs.mkdirSync(path.join(app, 'Contents', 'Frameworks'), { recursive: true });
  fs.copyFileSync(path.join(src, 'Renaski'), path.join(app, 'Contents', 'MacOS', 'Renaski'));
  fs.copyFileSync(path.join(src, 'libx.dylib'), path.join(app, 'Contents', 'Frameworks', 'libx.dylib'));
  fs.writeFileSync(path.join(app, 'Contents', 'Info.plist'), '<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict><key>CFBundleExecutable</key><string>Renaski</string><key>CFBundleIdentifier</key><string>test.fixture</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>');
  return app;
}
