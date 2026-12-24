import { existsSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import os from 'node:os';
import { parsePullLine, installPaths, type MachineFacts, type PullEvent } from './setup';

/*
 * The I/O of the guided local set-up (ADR 1072): Ollama's own HTTP API on
 * this machine, and read-only questions to the system. No process is started
 * here — not Ollama, not a shell — so nothing a person or a page typed can
 * become part of a command. The address is the local engine's, which
 * `ai-usage.ts:checkLocalAiUrl` holds to this machine.
 */

/** How long the check that the model loads may take: a first load reads gigabytes from disk. */
const VERIFY_TIMEOUT_MS = 180_000;
/** A pull stream that sends nothing for this long is taken as a lost connection. */
const STALL_TIMEOUT_MS = 120_000;
const GB = 1024 ** 3;

/** Memory, free disk where Ollama keeps models, and the system — each read on its own, a failed one null. */
export async function machineFacts(): Promise<MachineFacts> {
  const where = process.env.OLLAMA_MODELS || os.homedir();
  let freeDiskBytes: number | null = null;
  try {
    const s = await statfs(where);
    freeDiskBytes = Number(s.bavail) * Number(s.bsize);
  } catch {
    freeDiskBytes = null;
  }
  return { platform: process.platform, arch: process.arch, ramGb: Math.round((os.totalmem() / GB) * 10) / 10, freeDiskBytes };
}

/** Whether Ollama's program is on this computer (a file looked for, never run). */
export function ollamaInstalled(): boolean {
  return installPaths(process.platform, { LOCALAPPDATA: process.env.LOCALAPPDATA, HOME: process.env.HOME }).some((p) => existsSync(p));
}

/**
 * `POST {root}/api/pull`, the stream read line by line into `onEvent`. Resolves
 * on "success"; throws with Ollama's own message on an error line, a refused
 * request or a stream that ends early. Aborting `signal` closes the
 * connection — Ollama keeps what it has, and a later pull resumes from it.
 */
export async function pullModel(root: string, model: string, signal: AbortSignal, onEvent: (e: PullEvent) => void): Promise<void> {
  const stall = new AbortController();
  let stallTimer = setTimeout(() => stall.abort(), STALL_TIMEOUT_MS);
  const both = AbortSignal.any([signal, stall.signal]);
  try {
    const resp = await fetch(`${root}/api/pull`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: true }),
      signal: both,
    });
    if (!resp.ok || !resp.body) {
      const text = await resp.text().catch(() => '');
      throw new Error(parsePullLine(text)?.error ?? `HTTP ${resp.status}`);
    }
    const decoder = new TextDecoder();
    let buffered = '';
    let done = false;
    for await (const chunk of resp.body as unknown as AsyncIterable<Uint8Array>) {
      clearTimeout(stallTimer);
      stallTimer = setTimeout(() => stall.abort(), STALL_TIMEOUT_MS);
      buffered += decoder.decode(chunk, { stream: true });
      let nl: number;
      while ((nl = buffered.indexOf('\n')) >= 0) {
        const event = parsePullLine(buffered.slice(0, nl));
        buffered = buffered.slice(nl + 1);
        if (!event) continue;
        if (event.error) throw new Error(event.error);
        onEvent(event);
        if (event.status === 'success') done = true;
      }
    }
    const last = parsePullLine(buffered);
    if (last?.error) throw new Error(last.error);
    if (last) {
      onEvent(last);
      if (last.status === 'success') done = true;
    }
    if (!done) throw new Error(stall.signal.aborted ? 'timed out' : 'stream ended before success');
  } catch (err) {
    if (stall.signal.aborted && !signal.aborted) throw new Error('timed out');
    throw err;
  } finally {
    clearTimeout(stallTimer);
  }
}

/**
 * Whether the model loads and answers: one short chat with a fixed text —
 * never anything of the person's — and a small window, so the check is quick.
 */
export async function modelAnswers(root: string, model: string, signal: AbortSignal): Promise<{ ok: true } | { ok: false; message: string }> {
  const timeout = AbortSignal.timeout(VERIFY_TIMEOUT_MS);
  try {
    const resp = await fetch(`${root}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        messages: [{ role: 'user', content: 'Reply with the word OK.' }],
        options: { num_ctx: 2048, num_predict: 16 },
      }),
      signal: AbortSignal.any([signal, timeout]),
    });
    const body = (await resp.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
    if (!resp.ok) return { ok: false, message: typeof body?.error === 'string' ? body.error : `HTTP ${resp.status}` };
    if (!body || typeof body.message !== 'object' || body.message === null) return { ok: false, message: 'no message in the reply' };
    return { ok: true };
  } catch (err) {
    if (signal.aborted) throw err;
    return { ok: false, message: timeout.aborted ? 'timed out' : err instanceof Error ? err.message : String(err) };
  }
}
