import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { decodeHeader, htmlLinks, parseEml, parseSender, plainLinks } from './eml';

const bytes = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'utf8'));
const crlf = (lines: string[]): string => lines.join('\r\n');

const ALERT = crlf([
  'From: "Acme Careers" <jobs@acme.example>',
  'To: me@example.com',
  'Subject: =?UTF-8?B?157Xqdeo15XXqiDXl9eT16nXldeq?= for you',
  'Date: Thu, 22 Oct 2026 09:15:00 +0300',
  'Message-ID: <abc123@acme.example>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/alternative; boundary="b1"',
  '',
  'preamble',
  '--b1',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Senior Backend Engineer',
  'https://jobs.lever.co/acme/123',
  '--b1',
  'Content-Type: text/html; charset=utf-8',
  'Content-Transfer-Encoding: quoted-printable',
  '',
  '<p><a href=3D"https://jobs.lever.co/acme/123?utm_source=3Dmail">Senior Backend =',
  'Engineer</a><br>Acme =C2=B7 Tel Aviv</p>',
  '<a href=3D"https://acme.example/unsubscribe">Unsubscribe</a>',
  '--b1--',
  '',
]);

describe('parseEml', () => {
  it('reads the headers, the HTML part and its links', () => {
    const mail = parseEml(bytes(ALERT));
    assert.deepEqual(mail.from, { name: 'Acme Careers', address: 'jobs@acme.example', domain: 'acme.example' });
    assert.equal(mail.subject, 'משרות חדשות for you');
    assert.equal(mail.date?.toISOString(), '2026-10-22T06:15:00.000Z');
    assert.equal(mail.messageId, 'abc123@acme.example');
    assert.equal(mail.links.length, 2);
    assert.deepEqual(mail.links[0], { url: 'https://jobs.lever.co/acme/123?utm_source=mail', text: 'Senior Backend Engineer', context: 'Acme · Tel Aviv' });
    assert.match(mail.text, /Senior Backend Engineer/);
  });

  it('falls back to the plain part, base64, and never reads an attachment', () => {
    const plain = Buffer.from('Data Analyst at Beta\nhttps://beta.example/careers/42\n', 'utf8').toString('base64');
    const raw = crlf([
      'From: recruiter@beta.example',
      'Subject: A role',
      'Content-Type: multipart/mixed; boundary=x',
      '',
      '--x',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
      '',
      plain,
      '--x',
      'Content-Type: text/html',
      'Content-Disposition: attachment; filename="cv.html"',
      '',
      '<a href="https://evil.example/jobs/1">Engineer</a>',
      '--x--',
    ]);
    const mail = parseEml(bytes(raw));
    assert.equal(mail.from?.address, 'recruiter@beta.example');
    assert.equal(mail.from?.name, null);
    assert.deepEqual(mail.links, [{ url: 'https://beta.example/careers/42', text: 'Data Analyst at Beta', context: '' }]);
  });

  it('reads a forwarded mail inside a mail', () => {
    const raw = crlf([
      'From: me@example.com',
      'Subject: Fwd: job',
      'Content-Type: multipart/mixed; boundary=outer',
      '',
      '--outer',
      'Content-Type: text/plain',
      '',
      'Look at this',
      '--outer',
      'Content-Type: message/rfc822',
      '',
      'From: jobs@gamma.example',
      'Content-Type: text/html; charset=iso-8859-1',
      '',
      '<a href="https://boards.greenhouse.io/gamma/jobs/9">QA Engineer</a> Gamma',
      '--outer--',
    ]);
    const mail = parseEml(bytes(raw));
    assert.equal(mail.subject, 'Fwd: job');
    assert.deepEqual(
      mail.links.map((l) => l.url),
      ['https://boards.greenhouse.io/gamma/jobs/9'],
    );
  });

  it('a file that is no mail gives no links and no sender', () => {
    const mail = parseEml(bytes('just some words, no headers at all'));
    assert.equal(mail.from, null);
    assert.equal(mail.subject, '');
    assert.deepEqual(mail.links, []);
  });

  it('keeps only http(s) links', () => {
    const links = htmlLinks('<a href="mailto:a@b.c">mail</a><a href="javascript:alert(1)">x</a><a href=\'https://ok.example/jobs/1\'>Dev</a>');
    assert.deepEqual(links.map((l) => l.url), ['https://ok.example/jobs/1']);
  });

  it('stays quick on anchors nobody closed', () => {
    const started = Date.now();
    htmlLinks('<a href="https://x.example/">'.repeat(20_000));
    assert.ok(Date.now() - started < 3_000);
  });
});

describe('headers', () => {
  it('decodes Q words and joins adjacent encoded words', () => {
    assert.equal(decodeHeader('=?iso-8859-1?Q?Caf=E9_job?= =?utf-8?Q?_now?='), 'Café job now');
    assert.equal(decodeHeader('plain subject'), 'plain subject');
  });
  it('reads a sender without a name, and none at all', () => {
    assert.deepEqual(parseSender('<a@B.example>'), { name: null, address: 'a@b.example', domain: 'b.example' });
    assert.equal(parseSender(null), null);
  });
});

describe('plainLinks', () => {
  it('takes the words before the address, else the line above, and the line after', () => {
    const links = plainLinks('Frontend Developer\nhttps://x.example/jobs/7.\nRemote\n\nApply: https://y.example/apply/1');
    assert.deepEqual(links, [
      { url: 'https://x.example/jobs/7', text: 'Frontend Developer', context: 'Remote' },
      { url: 'https://y.example/apply/1', text: 'Apply', context: '' },
    ]);
  });
});

it('a named separator in a mail still parts the company from the place', () => {
  const [link] = htmlLinks('<a href="https://www.linkedin.com/jobs/view/4483975935/">Director of Product</a><p>Gotfriends &middot; Tel Aviv</p>');
  assert.equal(link?.context, 'Gotfriends · Tel Aviv');
});
