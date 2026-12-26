import childProcess from 'node:child_process';
import net from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';

/*
 * Keeps a test, a smoke run or a drill on this machine (ADR 1077). Installed
 * by the test bootstrap, the route smoke and the drill guard; the application
 * never installs it. Once on:
 *
 *  - a connection anywhere but loopback (or a local socket file) is refused:
 *    fetch, http, https, tls and pg all open their sockets through
 *    net.Socket.prototype.connect, which is where the refusal sits, with fetch
 *    refused earlier for a clearer message. So no mail is read or sent, no
 *    Telegram or Discord message goes out, no AI vendor, telemetry endpoint or
 *    job board is reached, whatever a fixture or a key says;
 *  - on loopback itself, the ports where a real service of the person's waits
 *    are refused too: a local model server (Ollama 11434, LM Studio 1234),
 *    which would answer a real AI call, and a Renaski dashboard (4747, 4748),
 *    where a request would write to the live install. A test's own server
 *    listens on a port the system picks, never on one of these;
 *  - the programs that would reach outside on their own are not started: the
 *    AI CLIs (they call their vendors), mail and browser openers, and the
 *    macOS keychain tool.
 *
 * A refusal throws NetworkIsolationError and is written to stderr. A refused
 * connection also marks the process failed, so a test that swallows the error
 * still fails the run: a test that needs the network is a bug. A refused
 * program is answered as a missing one (ENOENT): nothing ran, and every
 * caller takes the road it takes when the CLI is not installed.
 */

export class NetworkIsolationError extends Error {
  constructor(message: string) {
    super(`network isolation: ${message}`);
    this.name = 'NetworkIsolationError';
  }
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0:0:0:0:0:0:0:1']);

/** Programs a test never starts: each one reaches a service outside this machine, or the person's keychain. */
const OUTWARD_PROGRAMS = new Set(['claude', 'codex', 'gemini', 'agy', 'ollama', 'curl', 'wget', 'open', 'xdg-open', 'osascript', 'sendmail', 'mail', 'security']);

/** Loopback ports a test never connects to: a local AI server answers real calls, a dashboard writes to a live install. */
const RESERVED_LOOPBACK_PORTS = new Map<number, string>([
  [11434, 'a local AI server (Ollama)'],
  [1234, 'a local AI server (LM Studio)'],
  [4747, 'a Renaski dashboard'],
  [4748, 'a Renaski dashboard'],
]);

/** What a loopback port is kept for, or null when a test may use it. */
export function reservedLoopbackPort(port: number | string | undefined | null): string | null {
  const n = typeof port === 'string' ? Number(port) : port;
  return typeof n === 'number' && Number.isInteger(n) ? RESERVED_LOOPBACK_PORTS.get(n) ?? null : null;
}

/** The port a fetch() argument names (the scheme's default when none is written), or null. */
export function fetchTargetPort(input: unknown): number | null {
  try {
    const text = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url?: string })?.url;
    if (!text) return null;
    const u = new URL(text);
    return u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  } catch {
    return null;
  }
}

/** The port a Socket#connect call names: (options) or (port, host). */
export function socketTargetPort(args: readonly unknown[]): number | null {
  let first = args[0];
  if (Array.isArray(first)) first = first[0];
  if (first && typeof first === 'object') {
    const p = (first as { port?: unknown }).port;
    return typeof p === 'number' ? p : typeof p === 'string' && /^\d+$/.test(p) ? Number(p) : null;
  }
  if (typeof first === 'number') return first;
  if (typeof first === 'string' && /^\d+$/.test(first)) return Number(first);
  return null;
}

export function isLoopbackHost(host: string | undefined | null): boolean {
  if (host === undefined || host === null || host === '') return true; // Node's default is localhost
  const h = host.toLowerCase();
  return LOOPBACK_HOSTS.has(h) || /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h) || h.endsWith('.localhost');
}

/** The host a fetch() argument names, or null when it names none that can be read. */
export function fetchTargetHost(input: unknown): string | null {
  try {
    const text = typeof input === 'string' ? input : input instanceof URL ? input.href : (input as { url?: string })?.url;
    return text ? new URL(text).hostname : null;
  } catch {
    return null;
  }
}

/** The host a Socket#connect call names: (options), (port, host) or (path) for a local socket. */
export function socketTargetHost(args: readonly unknown[]): { local: true } | { local: false; host: string | undefined } {
  let first = args[0];
  // net.connect normalises its arguments into one array before calling Socket#connect.
  if (Array.isArray(first)) first = first[0];
  if (typeof first === 'string' && !/^\d+$/.test(first)) return { local: true }; // a socket file
  if (first && typeof first === 'object') {
    const o = first as { path?: unknown; host?: unknown };
    if (typeof o.path === 'string') return { local: true };
    return { local: false, host: typeof o.host === 'string' ? o.host : undefined };
  }
  return { local: false, host: typeof args[1] === 'string' ? args[1] : undefined };
}

function refusedName(file: string): boolean {
  const base = file.split(/[\\/]/).pop() ?? file;
  return OUTWARD_PROGRAMS.has(base.replace(/\.(exe|cmd|bat)$/i, '').toLowerCase());
}

/** A program path (spawn, execFile) or a command line (exec): either reading of it names a refused program. */
export function programRefused(file: string): boolean {
  return refusedName(file.trim()) || refusedName(file.trim().split(/\s+/)[0] ?? '');
}

function refuse(message: string): never {
  process.exitCode = 1;
  const err = new NetworkIsolationError(message);
  // Said even when the caller swallows the error: a refusal is never silent.
  process.stderr.write(`${err.message}\n`);
  throw err;
}

/** Where a refused program is sent: no such file, on any platform. */
const REFUSED_PROGRAM = '/nonexistent/renaski-network-isolation/refused-program';

let installed = false;

export function networkGuardInstalled(): boolean {
  return installed;
}

/** Install once per process. Idempotent. */
export function installNetworkGuard(): void {
  if (installed) return;
  installed = true;

  const originalFetch = globalThis.fetch;
  if (typeof originalFetch === 'function') {
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const host = fetchTargetHost(input);
      if (host === null || !isLoopbackHost(host)) {
        try {
          refuse(`fetch to ${host ?? 'an unreadable address'} was refused: tests stay on this machine`);
        } catch (err) {
          return Promise.reject(err);
        }
      }
      const kept = reservedLoopbackPort(fetchTargetPort(input));
      if (kept !== null) {
        try {
          refuse(`fetch to port ${fetchTargetPort(input)} was refused: it is ${kept}, not the test's own`);
        } catch (err) {
          return Promise.reject(err);
        }
      }
      return originalFetch(input, init);
    }) as typeof fetch;
  }

  const originalConnect = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function guardedConnect(this: net.Socket, ...args: unknown[]) {
    const target = socketTargetHost(args);
    if (!target.local && !isLoopbackHost(target.host)) {
      this.destroy();
      return refuse(`a connection to ${target.host} was refused: tests stay on this machine`);
    }
    const kept = target.local ? null : reservedLoopbackPort(socketTargetPort(args));
    if (kept !== null) {
      this.destroy();
      return refuse(`a connection to port ${socketTargetPort(args)} was refused: it is ${kept}, not the test's own`);
    }
    return (originalConnect as (...a: unknown[]) => net.Socket).apply(this, args);
  } as typeof net.Socket.prototype.connect;

  // A refused program is run as one that is not installed: the call goes on with a path that does not
  // exist, so Node answers ENOENT exactly where it would for a missing CLI, and every caller (the engine
  // probe asks `claude --version` on every settings page) takes its usual "not installed" road. Said on
  // stderr; the run is not failed for it, because nothing ran.
  const guardProgram = (file: unknown): unknown => {
    if (typeof file !== 'string' || !programRefused(file)) return file;
    process.stderr.write(`network isolation: "${path.basename(file.trim().split(/\s+/)[0] ?? file)}" was not started: it reaches a service outside this machine\n`);
    return REFUSED_PROGRAM;
  };
  const wrap = <F extends (...a: never[]) => unknown>(original: F): F => {
    const guarded = function guardedChild(this: unknown, file: unknown, ...rest: unknown[]) {
      return (original as unknown as (...a: unknown[]) => unknown).call(this, guardProgram(file), ...rest);
    };
    // execFile's own promisified form (util.promisify.custom) must be guarded too, or promisify(execFile) walks past.
    for (const key of Reflect.ownKeys(original)) {
      if (key === 'length' || key === 'name' || key === 'prototype') continue;
      const value = (original as unknown as Record<PropertyKey, unknown>)[key];
      Object.defineProperty(guarded, key, { value: key === promisify.custom && typeof value === 'function' ? wrap(value as F) : value, configurable: true, writable: true });
    }
    return guarded as unknown as F;
  };
  for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync'] as const) {
    (childProcess as unknown as Record<string, unknown>)[name] = wrap(childProcess[name] as (...a: never[]) => unknown);
  }
}
