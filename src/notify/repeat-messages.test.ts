import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatJobMessage, formatPackNotice, formatPageChangeMessage, formatTelegramDigest } from '../notifier';
import { formatDiscordDigest, formatDiscordPageChanges } from './discord';
import { messageText } from './lines';
import { formatStaleMessage } from '../jobs/stale-applications-format';
import type { AlertJob } from '../types';

/*
 * What the messages of 2026-12-28 and 29 look like under the new rules: the
 * live channel showed the same failing sources three digests running, the
 * same no-answer list two mornings running, a page-change notice with nothing
 * to say what changed, a link to 127.0.0.1 and "&amp;middot;" in a title.
 */

const quiet = ['365scores', 'Alice', 'Artlist'].map((name) => ({ name, atsType: 'CAREER_PAGE', status: 'unknown', streak: 51 }));

const job: AlertJob = {
  jobId: 339,
  title: 'Product Manager &amp;middot; Payments',
  companyName: 'Acme &amp;amp; Co',
  location: 'Tel Aviv &amp;middot; Hybrid',
  url: 'https://boards.example.com/acme/339',
  fitScore: 81,
  salaryMin: null,
  salaryMax: null,
  techMatch: [],
  redFlags: [],
  summary: '',
};

/** Telegram's reserved characters left bare outside a link target: each one would make the bot API refuse the message. */
function bareReserved(text: string): Set<string> {
  const bare = new Set<string>();
  const outsideUrls = text.replace(/\]\((?:\\.|[^\\)])*\)/g, ']');
  for (let i = 0; i < outsideUrls.length; i++) {
    const ch = outsideUrls[i]!;
    if (ch === '\\') i++;
    else if ('_*[]()~`>#+-=|{}.!'.includes(ch)) bare.add(ch);
  }
  return bare;
}

describe('a digest with the same failing sources as the last one', () => {
  it('names them in one short line, without the status and streak list', () => {
    const [full] = formatTelegramDigest([], quiet, 'Daily digest');
    const [folded] = formatTelegramDigest([], quiet, 'Daily digest', 0, 0, null, null, true);
    assert.match(full!, /unknown error ×51/);
    assert.doesNotMatch(folded!, /×|unknown error/);
    assert.match(folded!, /3 sources are still failing\*, as in the last digest: 365scores, Alice, Artlist\\\. Details on the Sources page\\\./);
    assert.ok(folded!.length < full!.length);
    assert.deepEqual([...bareReserved(folded!)].sort(), ['*']);
  });

  it('folds the same way on Discord', () => {
    const [folded] = formatDiscordDigest([], quiet, 'Daily digest', 0, 0, null, null, true);
    assert.match(folded!, /\*\*3 sources are still failing\*\*, as in the last digest: 365scores, Alice, Artlist\./);
  });

  it('still lists a match found since, in full, above the folded line', () => {
    const [text] = formatTelegramDigest([job], quiet, 'Daily digest', 0, 0, null, null, true);
    assert.match(text!, /Daily digest — 1 match/);
    assert.match(text!, /still failing/);
    assert.match(text!, /Product Manager · Payments/);
  });
});

describe('text a feed escaped twice', () => {
  it('reads as the character it stands for, never as an entity', () => {
    assert.equal(messageText('A &amp;middot; B'), 'A · B');
    assert.equal(messageText('Acme &amp;amp; Co'), 'Acme & Co');
    assert.equal(messageText('R&D at 5 &lt; 6'), 'R&D at 5 < 6');
    assert.equal(messageText('No entity here'), 'No entity here');
  });

  it('is decoded in an alert and in a plain reminder, then escaped for the channel', () => {
    const text = formatJobMessage(job);
    assert.doesNotMatch(text, /&amp;|&middot;/);
    assert.match(text, /\*Product Manager · Payments\* @ Acme & Co/);
    assert.match(text, /Tel Aviv · Hybrid/);
    const stale = formatStaleMessage(
      [{ jobId: 339, title: job.title, companyName: 'Acme', url: job.url, appliedAt: new Date('2026-12-01T00:00:00Z'), daysSince: 28, appliedWith: null }],
      14,
      { address: null, timeZone: 'UTC' },
    );
    assert.doesNotMatch(formatPackNotice(stale).join('\n'), /&amp;|&middot;/);
  });
});

describe('links on a phone', () => {
  it('an alert with a 127.0.0.1 dashboard address keeps the posting link and drops the dead one', () => {
    const text = formatJobMessage(job, 'http://127.0.0.1:4747');
    assert.match(text, /\[Apply →\]\(https:\/\/boards\.example\.com\/acme\/339\)/);
    assert.doesNotMatch(text, /127|Open in Renaski/);
  });

  it('a reminder line falls back to the posting itself', () => {
    const [, line] = formatStaleMessage(
      [{ jobId: 339, title: 'PM', companyName: 'Acme', url: job.url, appliedAt: new Date('2026-12-01T00:00:00Z'), daysSince: 28, appliedWith: null }],
      14,
      { address: 'http://127.0.0.1:4747', timeZone: 'UTC' },
    );
    assert.equal(line!.link, job.url);
  });
});

describe('the no-answer reminder when one application joined', () => {
  it('names the new one and counts the rest, instead of the whole list', () => {
    const lines = formatStaleMessage(
      [{ jobId: 339, title: 'PM', companyName: 'Acme', url: job.url, appliedAt: new Date('2026-12-14T00:00:00Z'), daysSince: 15, appliedWith: null }],
      14,
      { address: null, timeZone: 'UTC' },
      6,
    );
    assert.deepEqual(lines.map((l) => l.text), [
      '1 more application has had no answer for more than 14 days',
      '• PM @ Acme — applied Dec 14, 2026 (15 days ago)',
      '6 applications listed in earlier reminders are still waiting. The full list comes once a week.',
    ]);
  });
});

describe('a page-change notice', () => {
  const page = { companyName: 'Airwallex', url: 'https://careers.airwallex.com/', added: ['Senior Backend Engineer, Agentic AI (San Francisco)'], addedCount: 1, removedCount: 2 };

  it('says how many lines arrived and left, and quotes what arrived', () => {
    const text = formatPageChangeMessage([page]);
    assert.match(text, /• \[Airwallex\]\(https:\/\/careers\.airwallex\.com\/\) — lines added: 1, removed: 2/);
    assert.match(text, /“Senior Backend Engineer, Agentic AI \\\(San Francisco\\\)”/);
    assert.deepEqual([...bareReserved(text)].sort(), ['*', '[', ']']);
    assert.match(formatDiscordPageChanges([page]), /lines added: 1, removed: 2\n  “Senior Backend Engineer, Agentic AI \(San Francisco\)”/);
  });

  it('keeps the old one-line form for a change recorded before the watch went line by line', () => {
    assert.doesNotMatch(formatPageChangeMessage([{ companyName: 'Airwallex', url: page.url }]), /lines added/);
  });
});
