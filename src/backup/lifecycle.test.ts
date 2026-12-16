import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVITY_RETENTION_CHOICES, DISMISSED_RETENTION_CHOICES, confirmsErase, cutoffFor, exportFile, exportFileName, retentionChoice } from './lifecycle';

test('an export holds every table, with the old credential columns emptied', () => {
  const now = new Date('2026-10-22T10:00:00Z');
  const file = exportFile(
    {
      schema: '20261022200000_data_lifecycle',
      tables: [
        { name: 'app_settings', rows: [{ id: 1, aiKeys: { anthropic: 'sk-x' }, sourceKeys: null, locale: 'he' }] },
        { name: 'notification_target', rows: [{ id: 3, botToken: '123:abc', webhookUrl: null, name: 'me' }] },
        { name: 'claim', rows: [{ id: 7, canonicalText: 'Led a team' }] },
      ],
    },
    now,
  );
  assert.equal(file.format, 'job-copilot-export');
  assert.equal(file.exportedAt, '2026-10-22T10:00:00.000Z');
  assert.deepEqual(file.tables[0]!.rows, [{ id: 1, aiKeys: null, sourceKeys: null, locale: 'he' }]);
  assert.deepEqual(file.tables[1]!.rows, [{ id: 3, botToken: null, webhookUrl: null, name: 'me' }]);
  assert.deepEqual(file.tables[2]!.rows, [{ id: 7, canonicalText: 'Led a team' }]);
  assert.equal(exportFileName(now), 'job-copilot-export-2026-10-22.json');
});

test('only the exact word deletes', () => {
  assert.equal(confirmsErase('DELETE'), true);
  assert.equal(confirmsErase('  DELETE '), true);
  assert.equal(confirmsErase('delete'), false);
  assert.equal(confirmsErase(''), false);
  assert.equal(confirmsErase(undefined), false);
});

test('a retention answer is one of the choices', () => {
  assert.equal(retentionChoice('', ACTIVITY_RETENTION_CHOICES), null);
  assert.equal(retentionChoice('365', ACTIVITY_RETENTION_CHOICES), 365);
  assert.equal(retentionChoice('5', ACTIVITY_RETENTION_CHOICES), undefined);
  assert.equal(retentionChoice('', DISMISSED_RETENTION_CHOICES), undefined);
  assert.equal(retentionChoice('14', DISMISSED_RETENTION_CHOICES), 14);
  assert.equal(cutoffFor(2, new Date('2026-10-22T00:00:00Z')).toISOString(), '2026-10-20T00:00:00.000Z');
});
