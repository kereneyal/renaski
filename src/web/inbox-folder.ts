import { promises as fs } from 'node:fs';
import path from 'node:path';

/*
 * The one folder Renaski makes for a folder source (ADR 0062): an empty
 * `Renaski/inbox` in the home directory, offered on a local install so
 * there is a place no system permission stands in front of. It is created
 * and nothing more: what lands in it is the user's, and is only ever read
 * (datasets/folder-io.ts).
 */
export async function createInbox(home: string): Promise<string> {
  const inbox = path.join(home, 'Renaski', 'inbox');
  await fs.mkdir(inbox, { recursive: true });
  return inbox;
}

/** A dedicated, otherwise empty place for CSV files the person exports from Lin Israel. */
export async function createLinIsraelInbox(home: string): Promise<string> {
  const inbox = path.join(home, 'Renaski', 'lin-israel');
  await fs.mkdir(inbox, { recursive: true });
  return inbox;
}
