import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_HOLDINGS, blankTarget, compareTargets, gapsOf, interestOf, jobsLackingResearch, parseTargetFilter, passesFilter, stepFor, targetDraft, targetFromForm } from './model';

test('the form is read whole; the key is who hires, two spellings one target', () => {
  const ok = targetFromForm({ name: '  Acme, Inc. ', interest: 'very_interested', sector: '  fin   tech ', priority: 'high', notes: ' my own words ' });
  assert.ok(ok.ok);
  assert.deepEqual(ok.fields, { name: 'Acme, Inc.', interest: 'very_interested', sector: 'fin tech', priority: 'high', notes: 'my own words' });
  const other = targetFromForm({ name: 'ACME' });
  assert.ok(other.ok);
  assert.equal(other.key, ok.key);
  assert.equal(other.fields.interest, 'interested');
  assert.equal(other.fields.priority, 'normal');
  assert.equal(other.fields.sector, null);
  assert.deepEqual(targetFromForm({ name: ' ' }), { ok: false, field: 'name' });
  assert.deepEqual(targetFromForm({ name: '!!!' }), { ok: false, field: 'name' });
  assert.deepEqual(targetFromForm({ name: 'A', interest: 'obsessed' }), { ok: false, field: 'interest' });
  assert.deepEqual(targetFromForm({ name: 'A', priority: 'urgent' }), { ok: false, field: 'priority' });
  assert.deepEqual(targetFromForm({ name: 'A', notes: 'x'.repeat(4001) }), { ok: false, field: 'notes' });
});

test('a refused form keeps what was typed, a bad choice takes its default', () => {
  assert.deepEqual(targetDraft({ name: 'Draft', interest: 'nope', priority: 'low', sector: '', notes: 'n' }), { name: 'Draft', interest: 'interested', sector: null, priority: 'low', notes: 'n' });
  assert.deepEqual(blankTarget('  Beta '), { name: 'Beta', interest: 'interested', sector: null, priority: 'normal', notes: null });
  assert.equal(interestOf('gone'), 'interested');
});

test('gaps: research first, then postings, then a plan for the postings; a paused company owes nothing', () => {
  assert.deepEqual(gapsOf('interested', EMPTY_HOLDINGS), ['no_research', 'no_open_jobs']);
  assert.deepEqual(gapsOf('interested', { ...EMPTY_HOLDINGS, expiredResearch: 2 }), ['research_expired', 'no_open_jobs']);
  assert.deepEqual(gapsOf('exploring', { ...EMPTY_HOLDINGS, currentResearch: 1, openJobs: 3 }), ['jobs_without_follow_up']);
  assert.deepEqual(gapsOf('very_interested', { ...EMPTY_HOLDINGS, currentResearch: 1, openJobs: 3, openTasks: 1 }), []);
  assert.deepEqual(gapsOf('paused', EMPTY_HOLDINGS), []);
  assert.deepEqual(gapsOf('not_interested', EMPTY_HOLDINGS), []);
});

test('a gap leads to a page here, or to a plan; never to an action outside', () => {
  const t = { name: 'Acme & Co', employerKey: 'acme co' };
  assert.deepEqual(stepFor('no_research', t), { kind: 'page', href: '/research/new?company=Acme%20%26%20Co' });
  assert.deepEqual(stepFor('research_expired', t), { kind: 'page', href: '/research/new?company=Acme%20%26%20Co' });
  assert.deepEqual(stepFor('jobs_without_follow_up', t), { kind: 'page', href: '/follow-ups' });
  assert.deepEqual(stepFor('no_open_jobs', t), { kind: 'plan' });
});

test('order: pursued first, then priority, interest, name', () => {
  const rows = [
    { name: 'Zed', interest: 'paused' as const, priority: 'high' as const },
    { name: 'Beta', interest: 'interested' as const, priority: 'normal' as const },
    { name: 'Alpha', interest: 'interested' as const, priority: 'normal' as const },
    { name: 'Gamma', interest: 'exploring' as const, priority: 'high' as const },
    { name: 'Delta', interest: 'very_interested' as const, priority: 'normal' as const },
  ];
  assert.deepEqual([...rows].sort(compareTargets).map((r) => r.name), ['Gamma', 'Delta', 'Alpha', 'Beta', 'Zed']);
});

test('filters', () => {
  assert.equal(parseTargetFilter(undefined), 'all');
  assert.equal(parseTargetFilter('gaps'), 'gaps');
  assert.equal(parseTargetFilter('paused'), 'paused');
  assert.equal(parseTargetFilter('drop table'), 'all');
  assert.equal(passesFilter('gaps', 'interested', []), false);
  assert.equal(passesFilter('gaps', 'interested', ['no_research']), true);
  assert.equal(passesFilter('paused', 'interested', []), false);
  assert.equal(passesFilter('all', 'paused', []), true);
});

test('postings lacking research: own picks and targets, never an unnamed company', () => {
  const jobs = [
    { id: 1, employerKey: 'acme', status: 'SAVED' },
    { id: 2, employerKey: 'beta', status: 'APPLIED' },
    { id: 3, employerKey: 'gamma', status: 'NEW' },
    { id: 4, employerKey: 'delta', status: 'NEW' },
    { id: 5, employerKey: null, status: 'SAVED' },
  ];
  const out = jobsLackingResearch(jobs, new Set(['beta']), new Set(['gamma']));
  assert.deepEqual(out.map((j) => j.id), [1, 3]);
});
