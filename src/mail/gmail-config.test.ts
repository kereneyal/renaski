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
    const config = { clientId: 'desktop-client.apps.googleusercontent.com', query: 'from:(jobs@example.com OR careers@example.com)', maxMessages: 25, dailyEnabled: true };
    assert.equal(initialGmailQuery(config), '(from:(jobs@example.com OR careers@example.com)) newer_than:7d');
    assert.equal(mayReadGmail(config, false), false);
    assert.equal(mayReadGmail(config, true), true);
  });

  it('refuses an unlimited message cap', () => {
    assert.equal(GmailScanConfigSchema.safeParse({ clientId: '', query: 'from:jobs@example.com', maxMessages: 51, dailyEnabled: true }).success, false);
  });
});
