import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { defaultGmailScanConfig, GmailScanConfigSchema, initialGmailQuery, mayReadGmail } from './gmail-config';

describe('Gmail scan configuration', () => {
  it('starts narrow and disabled until the person writes a Gmail query', () => {
    const config = defaultGmailScanConfig();
    assert.equal(config.query, '');
    assert.equal(mayReadGmail(config, true), false);
    assert.equal(initialGmailQuery(config), null);
  });

  it('bounds the first review to the previous seven days', () => {
    const config = { clientId: 'desktop-client.apps.googleusercontent.com', query: 'from:(jobs@example.com OR careers@example.com)', maxMessages: 25, dailyEnabled: true, manualScanOkAt: null };
    assert.equal(initialGmailQuery(config), '(from:(jobs@example.com OR careers@example.com)) newer_than:7d');
    assert.equal(mayReadGmail(config, false), false);
    assert.equal(mayReadGmail(config, true), true);
  });

  it('refuses an unlimited message cap', () => {
    assert.equal(GmailScanConfigSchema.safeParse({ clientId: '', query: 'from:jobs@example.com', maxMessages: 51, dailyEnabled: true, manualScanOkAt: null }).success, false);
  });

  it('reads a legacy stored config with no dailyEnabled as off, so an upgrade never starts a read', () => {
    const parsed = GmailScanConfigSchema.safeParse({ clientId: '', query: 'from:jobs@example.com', maxMessages: 25 });
    assert.equal(parsed.success, true);
    assert.equal(parsed.success && parsed.data.dailyEnabled, false);
  });

  it('keeps an explicit true the person saved', () => {
    const parsed = GmailScanConfigSchema.safeParse({ clientId: '', query: 'from:jobs@example.com', maxMessages: 25, dailyEnabled: true });
    assert.equal(parsed.success && parsed.data.dailyEnabled, true);
  });

  it('defaults to off, with no manual scan recorded', () => {
    assert.equal(defaultGmailScanConfig().dailyEnabled, false);
    assert.equal(defaultGmailScanConfig().manualScanOkAt, null);
  });
});
