import { serve } from '@hono/node-server';
import type { Server } from 'node:http';
import { config } from '../config';
import { logger } from '../logger';
import { prisma } from '../db';
import { app } from './app';
import { announceReady, onLauncherStop, receiveDesktopToken } from '../local/child';
import { desktopMode } from '../local/desktop-mode';
import { stopCliChildren } from '../ai-provider';
import { desktopListenPlan } from './desktop-access';
import { armDesktopAccess, desktopAccessBound } from './desktop-guard';
import { autoUpdateCheck } from '../update-check';
import { forgetUpdateNotice } from './update-notice';

/** How long the dashboard waits for the launcher's access token in desktop mode before it gives up. */
const DESKTOP_TOKEN_WAIT_MS = 15_000;

let server: Server | null = null;

/*
 * The automatic update check (About & Updates): a minute after the dashboard
 * listens, then once an hour it asks whether the chosen interval has passed —
 * a day by default — and looks only then, and only while the person has it
 * switched on. It never holds up the start, and no page view asks anything.
 */
const UPDATE_FIRST_LOOK_MS = 60_000;
const UPDATE_LOOK_EVERY_MS = 60 * 60 * 1000;

function scheduleUpdateChecks(): void {
  const look = (): void => {
    autoUpdateCheck()
      .then((checked) => {
        if (checked) forgetUpdateNotice();
      })
      .catch((err: unknown) => logger.warn({ err }, 'update-check: automatic look failed'));
  };
  setTimeout(look, UPDATE_FIRST_LOOK_MS).unref();
  setInterval(look, UPDATE_LOOK_EVERY_MS).unref();
}

async function start(): Promise<void> {
  const desktop = desktopMode(process.env);
  // Desktop mode (ADR 1064, P1-2): loopback only, a port the system hands out, and the guard armed with this
  // launch's token before the socket opens — there is no moment the dashboard answers without it.
  const listen = desktop ? desktopListenPlan(process.env) : { hostname: config.WEB_HOST, port: config.WEB_PORT };
  if (desktop) armDesktopAccess(await receiveDesktopToken(DESKTOP_TOKEN_WAIT_MS));
  const started = serve({ fetch: app.fetch, port: listen.port, hostname: listen.hostname }, (info) => {
    if (desktop) desktopAccessBound(info.port);
    logger.info({ host: info.address, port: info.port }, 'web: listening');
    announceReady(desktop ? info.port : undefined);
  }) as Server;
  if (desktop) {
    // The dashboard speaks no WebSocket: an upgrade is refused before any handler sees it.
    started.on('upgrade', (_req, socket) => {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
    });
  }
  started.on('error', (err) => {
    // A bind that fails is not retried on another address: the launcher reports it and stops or restarts the dashboard.
    logger.error({ err }, 'web: could not listen');
    process.exit(1);
  });
  server = started;
  scheduleUpdateChecks();
}

async function shutdown(signal: string): Promise<void> {
  // A comparison's CLI call in flight would otherwise run on, orphaned, to its timeout (H43).
  logger.info({ signal, cliChildren: stopCliChildren() }, 'web: shutting down');
  if (!server) process.exit(0);
  server.close(() => {
    void prisma.$disconnect().finally(() => process.exit(0));
  });
  setTimeout(() => process.exit(0), 5_000).unref();
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
onLauncherStop((reason) => void shutdown(reason));

start().catch((err: unknown) => {
  // No token, a malformed one, or a binding desktop mode does not allow: the dashboard does not start.
  logger.error({ err: err instanceof Error ? err.message : String(err) }, 'web: refused to start');
  process.exit(1);
});
