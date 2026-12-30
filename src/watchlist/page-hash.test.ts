import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { CHANGE_ALERT_GAP_MS, compareLines, decideChange, lineKey, normalisePageText, pageHash, pageLines, readContentWatch } from './page-hash';

const NOW = new Date('2026-09-04T12:00:00Z');
const page = (body: string) => `<!doctype html><html><body>${body}</body></html>`;

describe('normalisePageText', () => {
  it('keeps the prose and drops the markup', () => {
    assert.equal(normalisePageText(page('<h1>Careers</h1><p>We are hiring.</p>')), 'Careers We are hiring.');
  });

  // Measured: raw HTML changed on 4 of 10 careers pages between two fetches
  // ninety seconds apart. Every difference was in an attribute or a script.
  it('ignores the nonce, build id and session token that live in the markup', () => {
    const a = '<html><head><meta name="csp-nonce" content="abc123"><script>window.__BUILD="9f2c"</script></head><body><h1>Careers</h1></body></html>';
    const b = '<html><head><meta name="csp-nonce" content="zzz999"><script>window.__BUILD="0a11"</script></head><body><h1>Careers</h1></body></html>';
    assert.equal(pageHash(a), pageHash(b));
  });

  it('ignores a reflow that only moves the same words', () => {
    assert.equal(pageHash(page('<p>Open roles</p>')), pageHash(page('<p>Open\n\n   roles</p>')));
  });

  // The §17 plan proposed masking digits. On the sample, every digit in the
  // prose WAS the signal.
  it('keeps the counts a careers page publishes', () => {
    assert.notEqual(pageHash(page('<p>92 positions</p>')), pageHash(page('<p>93 positions</p>')));
    assert.notEqual(pageHash(page('<p>0 Job</p>')), pageHash(page('<p>1 Job</p>')));
  });

  it('keeps a word change, because a reader decides whether it matters', () => {
    assert.notEqual(pageHash(page('<p>Senior Engineer</p>')), pageHash(page('<p>Staff Engineer</p>')));
  });

  it('is stable across runs and short enough for a column', () => {
    const h = pageHash(page('<p>Careers</p>'));
    assert.equal(h, pageHash(page('<p>Careers</p>')));
    assert.equal(h.length, 32);
    assert.match(h, /^[0-9a-f]+$/);
  });
});

describe('decideChange', () => {
  /** A row whose last reported version is `body`, alerted at `alertedAt`. */
  const seen = (body: string | null, alertedAt: Date | null = null) => ({
    lastContentHash: body === null ? null : pageHash(page(body)),
    lastContentAlertAt: alertedAt,
    contentWatch: body === null ? null : { lines: pageLines(page(body)).map(lineKey) },
  });

  it('says nothing the first time — there is no change yet', () => {
    const d = decideChange(seen(null), page('<p>Careers</p>'), NOW);
    assert.equal(d.kind, 'first');
    assert.equal((d as { hash: string }).hash, pageHash(page('<p>Careers</p>')));
    assert.deepEqual((d as { lines: string[] }).lines, [lineKey('Careers')]);
  });

  // A row from before the line-by-line watch: its next read is a baseline, so
  // the update does not report every watched page as changed on one morning.
  it('takes a silent baseline on a row that has a hash and no lines yet', () => {
    const legacy = { lastContentHash: 'f'.repeat(32), lastContentAlertAt: null, contentWatch: null };
    assert.equal(decideChange(legacy, page('<p>Anything at all</p>'), NOW).kind, 'first');
  });

  it('is quiet while the text is what we last reported', () => {
    assert.equal(decideChange(seen('<p>Careers</p>'), page('<p>Careers</p>'), NOW).kind, 'unchanged');
  });

  // The same blocks in another order — a carousel, a shuffled "featured" list —
  // changed the whole-text hash every time (2026-12-29, Airwallex).
  it('is quiet when the page only shows the same lines in another order', () => {
    const before = '<p>Senior Counsel</p><p>Sales Manager</p><p>Head of Startups</p>';
    const after = '<p>Head of Startups</p><p>Senior Counsel</p><p>Sales Manager</p>';
    assert.notEqual(pageHash(page(before)), pageHash(page(after)));
    assert.equal(decideChange(seen(before), page(after), NOW).kind, 'unchanged');
  });

  it('is quiet when only a number or a bullet on a line of its own moves', () => {
    assert.equal(decideChange(seen('<p>Open roles</p><p>05</p>'), page('<p>Open roles</p><p>19</p>'), NOW).kind, 'unchanged');
  });

  it('reports a change when we have not said so today, and names the line that arrived', () => {
    const d = decideChange(seen('<p>Careers</p><p>Senior Counsel</p>', new Date(NOW.getTime() - CHANGE_ALERT_GAP_MS)), page('<p>Careers</p><p>Staff Engineer</p>'), NOW);
    assert.equal(d.kind, 'changed');
    const { change, hash } = d as { change: { added: string[]; addedCount: number; removedCount: number }; hash: string };
    assert.equal(hash, pageHash(page('<p>Careers</p><p>Staff Engineer</p>')));
    assert.deepEqual(change.added, ['Staff Engineer']);
    assert.equal(change.addedCount, 1);
    assert.equal(change.removedCount, 1);
  });

  it('keeps the counts a careers page publishes as a change', () => {
    assert.equal(decideChange(seen('<p>92 positions</p>'), page('<p>93 positions</p>'), NOW).kind, 'changed');
  });

  it('quotes at most three lines, each cut short', () => {
    const many = ['A role one', 'A role two', 'A role three', 'A role four', `Long ${'x'.repeat(300)}`].map((l) => `<p>${l}</p>`).join('');
    const d = decideChange(seen('<p>Careers</p>'), page(`<p>Careers</p>${many}`), NOW) as { change: { added: string[]; addedCount: number } };
    assert.equal(d.change.addedCount, 5);
    assert.deepEqual(d.change.added, ['A role one', 'A role two', 'A role three']);
    assert.ok(compareLines([], [`Long ${'x'.repeat(300)}`]).added[0]!.length <= 120);
  });

  it('reports a change when we have never alerted', () => {
    assert.equal(decideChange(seen('<p>Old</p>', null), page('<p>New</p>'), NOW).kind, 'changed');
  });

  // The lines are only advanced on an alert, so a change inside the quiet
  // window is still pending at the next allowed check rather than swallowed.
  it('holds a change that lands less than a day after the last alert', () => {
    const anHourAgo = new Date(NOW.getTime() - 60 * 60 * 1000);
    assert.equal(decideChange(seen('<p>Old</p>', anHourAgo), page('<p>New</p>'), NOW).kind, 'held');
  });

  it('releases it once a full day has passed', () => {
    const justOver = new Date(NOW.getTime() - CHANGE_ALERT_GAP_MS - 1);
    assert.equal(decideChange(seen('<p>Old</p>', justOver), page('<p>New</p>'), NOW).kind, 'changed');
  });

  it('a page that changes twice inside the window still alerts once, on the newest text', () => {
    const recent = new Date(NOW.getTime() - 60 * 60 * 1000);
    assert.equal(decideChange(seen('<p>Old</p>', recent), page('<p>Second</p>'), NOW).kind, 'held');
    const tomorrow = new Date(NOW.getTime() + CHANGE_ALERT_GAP_MS);
    const d = decideChange(seen('<p>Old</p>', recent), page('<p>Third</p>'), tomorrow);
    assert.equal(d.kind, 'changed');
    assert.deepEqual((d as { change: { added: string[] } }).change.added, ['Third']);
  });

  // Two mornings in a row (the Airwallex notices of 2026-12-28 and 29): the
  // second notice comes only when the page differs from what the first reported.
  it('says nothing the day after a notice when the page is still the reported version', () => {
    const reported = seen('<p>Careers</p><p>Staff Engineer</p>', NOW);
    const tomorrow = new Date(NOW.getTime() + CHANGE_ALERT_GAP_MS + 1);
    assert.equal(decideChange(reported, page('<p>Staff Engineer</p><p>Careers</p>'), tomorrow).kind, 'unchanged');
  });
});

describe('readContentWatch', () => {
  it('reads what the row stores and refuses anything else', () => {
    const lines = [lineKey('Careers')];
    const pending = { lines, added: ['Careers'], addedCount: 1, removedCount: 0 };
    assert.deepEqual(readContentWatch({ lines, pending }), { lines, pending });
    assert.deepEqual(readContentWatch({ lines, pending: { lines: 'x' } }), { lines });
    assert.equal(readContentWatch(null), null);
    assert.equal(readContentWatch({ lines: ['not a key'] }), null);
    assert.equal(readContentWatch([lines]), null);
  });
});
