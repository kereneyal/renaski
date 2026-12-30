import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceLine } from './pages/attribution';
import { formatJobMessage } from '../notifier';
import { formatDiscordAlert } from '../notify/discord';

test('a posting from the person\'s own folder says which folder and which file', () => {
  assert.equal(
    sourceLine('alert-run.json', 'Tool output', { atsType: 'FOLDER', atsToken: '/home/a/inbox' }),
    'From your folder: Tool output / alert-run.json',
  );
});

test('a posting with no file says what its vendor asks for, or nothing', () => {
  assert.match(sourceLine(null, 'Adzuna GB', { atsType: 'ADZUNA', atsToken: 'gb' }) ?? '', /^Jobs by Adzuna/);
  assert.match(sourceLine(undefined, 'France Travail', { atsType: 'FRANCETRAVAIL', atsToken: 'codeROME=M1805' }) ?? '', /^Source: France Travail/);
  assert.equal(sourceLine(null, 'Acme', { atsType: 'GREENHOUSE', atsToken: 'acme' }), null);
  // A pasted job reaches the alert with no source at all.
  assert.equal(sourceLine(undefined, 'Acme', undefined), null);
});

test('a feed whose API terms ask to be named is named in the message', () => {
  assert.equal(sourceLine(null, 'Remotive Feed', { atsType: 'REMOTIVE', atsToken: 'remotive' }), 'Source: Remotive');
  assert.equal(sourceLine(null, 'RemoteOK Feed', { atsType: 'REMOTEOK', atsToken: 'remoteok' }), 'Source: Remote OK');
});

test('a Remotive or Remote OK alert carries the source and the link to its page there, on both channels', () => {
  const base = { title: 'Support Specialist', companyName: 'Acme', location: 'Worldwide', fitScore: 82, salaryMin: null, salaryMax: null, techMatch: [], redFlags: [], summary: 'Fits.' };
  for (const [atsType, name, url] of [
    ['REMOTIVE', 'Remotive', 'https://remotive.com/remote-jobs/customer-support/support-specialist-123'],
    ['REMOTEOK', 'Remote OK', 'https://remoteok.com/remote-jobs/remote-support-acme-1130000'],
  ] as const) {
    const job = { ...base, url, attribution: sourceLine(null, name, { atsType, atsToken: 'x' }) };
    const telegram = formatJobMessage(job);
    const discord = formatDiscordAlert(job);
    assert.ok(telegram.includes(`Source: ${name}`) && telegram.includes(`](${url})`), telegram);
    assert.ok(discord.includes(`Source: ${name}`) && discord.includes(`<${url}>`), discord);
  }
});

test('a Remote OK alert with no usable link still names the source and offers no dead Apply line', () => {
  const job = { title: 'Support Specialist', companyName: 'Acme', location: 'Worldwide', fitScore: 82, salaryMin: null, salaryMax: null, techMatch: [], redFlags: [], summary: 'Fits.', url: '', attribution: sourceLine(null, 'Remote OK', { atsType: 'REMOTEOK', atsToken: 'x' }) };
  for (const text of [formatJobMessage(job), formatDiscordAlert(job)]) {
    assert.ok(text.includes('Source: Remote OK'), text);
    assert.ok(!text.includes('Apply'), text);
  }
});
