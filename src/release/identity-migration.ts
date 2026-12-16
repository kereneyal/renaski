import path from 'node:path';
import { desktopDefaultDataDir, keychainServiceFor, legacyDataDir } from '../local/desktop-mode';

/*
 * A rehearsal of the move from the local-QA identity to a permanent one (ADR
 * 1064, P3-M1b2a), on invented identifiers and an in-memory machine: a file
 * system, a Keychain and a lock, each recording every access. The apps in it ask
 * the product's own functions where their data lives and which Keychain service
 * they use, so what the rehearsal shows is what the product does: neither depends
 * on the bundle identifier. It touches no folder, no Keychain and no real
 * identity; nothing in it is a migration tool.
 */

export interface Access {
  kind: 'file' | 'keychain';
  op: 'read' | 'write';
  target: string;
}

export class MockSystem {
  readonly files = new Map<string, string>();
  readonly keychain = new Map<string, string>();
  readonly log: Access[] = [];
  /** Apps that are installed, by bundle identifier. */
  readonly installed = new Set<string>();
  /** The one app running on each data folder. */
  readonly running = new Map<string, string>();
  readonly home = '/mock/home';
  readonly legacyDir = legacyDataDir('darwin', {}, this.home);
  readonly legacyService = 'Renaski';

  seedLegacy(): void {
    this.files.set(`${this.legacyDir}/legacy.db`, 'legacy data');
    this.keychain.set(`${this.legacyService}/backup-key`, 'legacy secret');
  }
}

export class IsolationBreach extends Error {}

const ENV = { APPLYPACK_DESKTOP: '1', APPLYPACK_DESKTOP_PROFILE: 'production' } as NodeJS.ProcessEnv;

/** An installed app of one identifier, as the product would run it. Its data folder and Keychain service come from the product's functions, never from the identifier. */
export class MockApp {
  readonly dataDir: string;
  readonly service: string;
  constructor(private readonly sys: MockSystem, readonly bundleId: string) {
    const dir = desktopDefaultDataDir('darwin', ENV, sys.home);
    if (!dir) throw new IsolationBreach('desktop mode did not give a data folder');
    this.dataDir = dir;
    this.service = keychainServiceFor(ENV);
  }

  private guardFile(target: string): void {
    if (target === this.sys.legacyDir || target.startsWith(`${this.sys.legacyDir}/`)) throw new IsolationBreach('the legacy Renaski folder is never opened by the desktop app');
  }

  private guardService(): void {
    if (this.service === this.sys.legacyService) throw new IsolationBreach('the legacy Keychain service is never used by the desktop app');
  }

  start(): void {
    if (!this.sys.installed.has(this.bundleId)) throw new Error(`${this.bundleId} is not installed`);
    const holder = this.sys.running.get(this.dataDir);
    if (holder !== undefined) throw new IsolationBreach(`the data folder is in use by ${holder}: two apps never run on one folder`);
    this.sys.running.set(this.dataDir, this.bundleId);
  }

  stop(): void {
    if (this.sys.running.get(this.dataDir) === this.bundleId) this.sys.running.delete(this.dataDir);
  }

  writeData(name: string, value: string): void {
    const target = path.posix.normalize(`${this.dataDir}/${name}`);
    this.guardFile(target);
    this.sys.log.push({ kind: 'file', op: 'write', target });
    this.sys.files.set(target, value);
  }

  readData(name: string): string | undefined {
    const target = path.posix.normalize(`${this.dataDir}/${name}`);
    this.guardFile(target);
    this.sys.log.push({ kind: 'file', op: 'read', target });
    return this.sys.files.get(target);
  }

  writeSecret(account: string, value: string): void {
    this.guardService();
    this.sys.log.push({ kind: 'keychain', op: 'write', target: `${this.service}/${account}` });
    this.sys.keychain.set(`${this.service}/${account}`, value);
  }

  readSecret(account: string): string | undefined {
    this.guardService();
    this.sys.log.push({ kind: 'keychain', op: 'read', target: `${this.service}/${account}` });
    return this.sys.keychain.get(`${this.service}/${account}`);
  }
}

/** Whether anything in the access log touched the legacy install. */
export function legacyTouched(sys: MockSystem): Access[] {
  return sys.log.filter((a) => a.target === sys.legacyDir || a.target.startsWith(`${sys.legacyDir}/`) || a.target.startsWith(`${sys.legacyService}/`));
}

/**
 * The places macOS and Electron key by bundle identifier: preferences, caches, saved window state, HTTP storage,
 * WebKit data. A change of identifier starts each of these empty. The rehearsal holds the product to keeping nothing
 * that matters in any of them, so a change of identifier loses window positions and caches, never data.
 */
export function bundleKeyedLocations(bundleId: string, home: string): string[] {
  const lib = `${home}/Library`;
  return [`${lib}/Preferences/${bundleId}.plist`, `${lib}/Caches/${bundleId}`, `${lib}/Saved Application State/${bundleId}.savedState`, `${lib}/HTTPStorages/${bundleId}`, `${lib}/WebKit/${bundleId}`, `${lib}/Application Support/${bundleId}`, `${lib}/Containers/${bundleId}`];
}
