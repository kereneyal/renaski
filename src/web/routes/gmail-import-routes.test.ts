import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { guardedMethod, sameOriginPost } from '../same-origin';

/* The import routes are POST-only and sit behind the cross-origin write guard. These cases are the decision the guard makes for them. */

const post = (over: Partial<Parameters<typeof sameOriginPost>[0]>) => sameOriginPost({ origin: undefined, secFetchSite: undefined, host: 'localhost:3000', forwardedHost: undefined, referer: undefined, ...over });

describe('import routes: cross-origin writes are refused', () => {
  it('the three import POST routes are guarded methods', () => {
    assert.equal(guardedMethod('POST'), true);
    assert.equal(guardedMethod('GET'), false, 'the panel itself is a read');
  });

  it('a POST from another origin is refused (approve, preview and revoke alike)', () => {
    assert.equal(post({ origin: 'https://attacker.example' }).ok, false);
    assert.equal(post({ secFetchSite: 'cross-site' }).ok, false);
    assert.equal(post({ referer: 'https://attacker.example/page' }).ok, false);
  });

  it('a POST from the dashboard itself is allowed', () => {
    assert.equal(post({ origin: 'http://localhost:3000' }).ok, true);
    assert.equal(post({ secFetchSite: 'same-origin' }).ok, true);
  });
});
