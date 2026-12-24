import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { GmailReadError, type GmailFetch } from './gmail-read';
import { oldestSlice, listSlice, readSlice, gmailCounter, SliceTooDenseError, MAX_PAGES, type Countable } from './gmail-import-run';

/* Synthetic only: messages are invented, times are seconds from an arbitrary epoch. */

const T0 = Date.parse('2026-12-20T00:00:00.000Z');
const at = (seconds: number) => new Date(T0 + seconds * 1000);

/** A counter over fixed message times: the count of times in [start, end), capped at limit + 1. */
const countOver = (times: number[]): Countable => async (window, limit) => {
  const n = times.filter((t) => at(t).getTime() >= window.start.getTime() && at(t).getTime() < window.end.getTime()).length;
  return Math.min(n, limit + 1);
};

describe('oldestSlice', () => {
  it('a window within the limit is taken whole', async () => {
    const slice = await oldestSlice({ start: at(0), end: at(100) }, 5, countOver([10, 20, 30]));
    assert.equal(slice.complete, true);
    assert.equal(slice.end.getTime(), at(100).getTime());
  });

  it('an over-full window yields the oldest slice that fits, and the cursor end is inside the window', async () => {
    const times = [10, 20, 30, 40, 50, 60, 70];
    const slice = await oldestSlice({ start: at(0), end: at(100) }, 3, countOver(times));
    assert.equal(slice.complete, false);
    assert.ok(slice.end.getTime() < at(100).getTime());
    const inSlice = times.filter((t) => t * 1000 + T0 < slice.end.getTime()).length;
    assert.ok(inSlice <= 3, `the slice holds at most the limit (got ${inSlice})`);
    assert.ok(inSlice > 0);
  });

  it('draining a busy window slice by slice reads every message exactly once, in order, and terminates', async () => {
    const times = Array.from({ length: 23 }, (_, i) => 3 + i * 4);
    const count = countOver(times);
    let cursor = at(0);
    const end = at(120);
    const seen: number[] = [];
    for (let guard = 0; guard < 100; guard++) {
      const slice = await oldestSlice({ start: cursor, end }, 4, count);
      const inSlice = times.filter((t) => at(t).getTime() >= slice.start.getTime() && at(t).getTime() < slice.end.getTime());
      assert.ok(inSlice.length <= 4, 'no slice is over the limit');
      seen.push(...inSlice);
      if (slice.complete) break;
      cursor = slice.end;
    }
    assert.deepEqual(seen, times, 'every message once, oldest first, none skipped');
  });

  it('more messages than the limit inside one second cannot be split: the run stops with a policy error, never a partial guess', async () => {
    await assert.rejects(oldestSlice({ start: at(50), end: at(100) }, 2, countOver([50, 50, 50, 50])), SliceTooDenseError);
  });
});

/** A fake Gmail: list and raw GETs, honouring the window query, page tokens and transient failures. */
function fakeGmail(messages: { id: string; time: number; eml: string }[], options: { pageSize?: number; failRaw?: Map<string, number>; failListPages?: number; unreadable?: Set<string> } = {}): GmailFetch {
  return async (input: string) => {
    const url = new URL(input);
    const json = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body });
    if (url.pathname.endsWith('/messages') && url.searchParams.has('q')) {
      if (options.failListPages && options.failListPages > 0) {
        options.failListPages -= 1;
        return json({ error: { status: 'RESOURCE_EXHAUSTED', details: [] } }, 429);
      }
      const q = url.searchParams.get('q') ?? '';
      const after = Number(/after:(\d+)/.exec(q)?.[1] ?? 0);
      const before = Number(/before:(\d+)/.exec(q)?.[1] ?? Number.MAX_SAFE_INTEGER);
      const pool = messages.filter((m) => {
        const sec = Math.floor((T0 + m.time * 1000) / 1000);
        return sec >= after && sec < before;
      }).sort((a, b) => b.time - a.time);
      const offset = Number((url.searchParams.get('pageToken') ?? 'p:0').slice(2));
      const size = Math.min(Number(url.searchParams.get('maxResults') ?? 100), options.pageSize ?? 100);
      const page = pool.slice(offset, offset + size);
      const body: Record<string, unknown> = { messages: page.map((m) => ({ id: m.id, threadId: m.id })) };
      if (offset + size < pool.length) body.nextPageToken = `p:${offset + size}`;
      return json(body);
    }
    const raw = /\/messages\/([^/?]+)\?format=raw/.exec(url.pathname + url.search);
    if (raw) {
      const id = decodeURIComponent(raw[1]!);
      const left = options.failRaw?.get(id) ?? 0;
      if (left > 0) {
        options.failRaw?.set(id, left - 1);
        return json({ error: { status: 'RESOURCE_EXHAUSTED', details: [] } }, 429);
      }
      if (options.unreadable?.has(id)) return json({});
      const message = messages.find((m) => m.id === id);
      return json({ raw: Buffer.from(message?.eml ?? '').toString('base64url') });
    }
    return json({}, 404);
  };
}

const eml = (label: string) => ['From: Synthetic Alerts <alerts@example-alerts.test>', `Subject: ${label}`, 'Date: Sun, 20 Dec 2026 00:00:00 +0000', 'Content-Type: text/plain; charset=utf-8', '', 'body'].join('\r\n');

describe('listSlice paging', () => {
  it('pages through the slice, keeps each id once, and returns them oldest first', async () => {
    const messages = [1, 2, 3, 4, 5].map((n) => ({ id: `m${n}`, time: n * 10, eml: eml(`m${n}`) }));
    const ids = await listSlice('synthetic-token', '(from:alerts)', { start: at(0), end: at(100) }, 10, fakeGmail(messages, { pageSize: 2 }));
    assert.deepEqual(ids, ['m1', 'm2', 'm3', 'm4', 'm5']);
  });

  it('stops at the page cap and never loops', async () => {
    const messages = Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, time: 1 + i, eml: eml(`x${i}`) }));
    const ids = await listSlice('synthetic-token', '(from:alerts)', { start: at(0), end: at(100) }, 40, fakeGmail(messages, { pageSize: 2 }));
    assert.equal(ids.length, 2 * MAX_PAGES);
  });

  it('a transient list failure is thrown, so nothing is planned from a partial list', async () => {
    const messages = [{ id: 'a', time: 5, eml: eml('a') }];
    await assert.rejects(listSlice('synthetic-token', '(from:alerts)', { start: at(0), end: at(100) }, 10, fakeGmail(messages, { failListPages: 1 })), GmailReadError);
  });

  it('the counter reports the count of the window, capped at limit plus one', async () => {
    const messages = [1, 2, 3].map((n) => ({ id: `c${n}`, time: n, eml: eml(`c${n}`) }));
    const count = gmailCounter('synthetic-token', '(from:alerts)', fakeGmail(messages));
    assert.equal(await count({ start: at(0), end: at(100) }, 2), 3);
    assert.equal(await count({ start: at(0), end: at(2) }, 5), 1);
  });
});

describe('readSlice', () => {
  it('an unreadable message is counted as failed and passed over; the rest are read', async () => {
    const messages = [{ id: 'ok', time: 1, eml: eml('ok') }, { id: 'bad', time: 2, eml: '' }];
    const result = await readSlice('synthetic-token', ['ok', 'bad'], fakeGmail(messages, { unreadable: new Set(['bad']) }));
    assert.equal(result.mails.length, 1);
    assert.equal(result.failed, 1);
  });

  it('a transient read failure is thrown, so the run stops before anything is written', async () => {
    const messages = [{ id: 'ok', time: 1, eml: eml('ok') }, { id: 'later', time: 2, eml: eml('later') }];
    await assert.rejects(readSlice('synthetic-token', ['ok', 'later'], fakeGmail(messages, { failRaw: new Map([['later', 1]]) })), GmailReadError);
  });
});
