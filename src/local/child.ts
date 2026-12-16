import { heldMessage } from '../secrets/master-key';
import { isLauncherMessage, type LauncherMessage } from './supervise';

/*
 * The worker's and the dashboard's side of `npm start`. Without a launcher —
 * Docker, CI, `npm run dev` — there is no IPC channel and both are no-ops.
 */

/** Whether `npm start`'s launcher started this process: it talks to it over IPC. */
export function underLauncher(): boolean {
  return typeof process.send === 'function';
}

export function announceReady(port?: number): void {
  const ready: LauncherMessage = port === undefined ? { type: 'ready' } : { type: 'ready', port };
  process.send?.(ready);
}

/**
 * The access token the launcher hands the dashboard in desktop mode (ADR 1064,
 * P1-2), over IPC only. No launcher, no token in time, or a message that is
 * not one: rejected, and the dashboard does not start.
 */
export function receiveDesktopToken(timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!process.send) {
      reject(new Error('desktop mode needs the launcher: no IPC channel'));
      return;
    }
    const early = heldMessage('desktop-auth');
    if (early) {
      resolve((early as { token?: unknown }).token as string);
      return;
    }
    const timer = setTimeout(() => {
      process.off('message', onMessage);
      reject(new Error('the launcher sent no desktop access token'));
    }, timeoutMs);
    const onMessage = (message: unknown) => {
      if (!isLauncherMessage(message, 'desktop-auth')) return;
      clearTimeout(timer);
      process.off('message', onMessage);
      resolve((message as { token?: unknown }).token as string);
    };
    process.on('message', onMessage);
  });
}

/** Stop when the launcher asks, or when it is gone (killed, or its terminal closed). */
export function onLauncherStop(stop: (reason: string) => void): void {
  if (!process.send) return;
  if (heldMessage('shutdown')) {
    stop('launcher');
    return;
  }
  process.on('message', (message) => {
    if (isLauncherMessage(message, 'shutdown')) stop('launcher');
  });
  process.on('disconnect', () => stop('launcher gone'));
}
