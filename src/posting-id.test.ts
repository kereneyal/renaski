import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { canonicalPostingId, withoutMailTokens } from './posting-id';

const alert = (n: number) => `https://www.linkedin.com/comm/jobs/view/4483975935/?trackingId=t${n}&refId=r${n}&lipi=l${n}&midToken=m&midSig=s${n}&trk=x&trkEmail=e${n}&eid=i${n}&otpToken=o${n}`;

describe('canonicalPostingId', () => {
  it('reads one LinkedIn job the same from every mail and from its public page', () => {
    assert.equal(canonicalPostingId(alert(1)), 'linkedin:4483975935');
    assert.equal(canonicalPostingId(alert(2)), canonicalPostingId(alert(1)));
    assert.equal(canonicalPostingId('https://www.linkedin.com/jobs/view/senior-product-manager-at-acme-4483975935'), 'linkedin:4483975935');
    assert.equal(canonicalPostingId('https://il.linkedin.com/jobs/view/4483975935/'), 'linkedin:4483975935');
  });

  it('tells two jobs apart', () => {
    assert.notEqual(canonicalPostingId(alert(1)), canonicalPostingId('https://www.linkedin.com/jobs/view/4486190830/'));
  });

  it('reads one Greenhouse job from its board and from a company page', () => {
    assert.equal(canonicalPostingId('https://www.riskified.com/careers/job-description/?gh_jid=8905019002'), 'greenhouse:8905019002');
    assert.equal(canonicalPostingId('https://www.riskified.com/job-description/?gh_jid=8905019002&gh_src=6e30d8v82us'), 'greenhouse:8905019002');
    assert.equal(canonicalPostingId('https://job-boards.greenhouse.io/riskified/jobs/8905019002?gh_src=x'), 'greenhouse:8905019002');
  });

  it('says nothing about a link that names no posting', () => {
    for (const raw of ['https://www.linkedin.com/feed/', 'https://evil.example/jobs/view/4483975935', 'https://acme.com/careers/1234567', 'not a link', 'https://acme.com/?gh_jid=abc']) {
      assert.equal(canonicalPostingId(raw), null, raw);
    }
  });
});

describe('withoutMailTokens', () => {
  it('keeps nothing of the mail on a LinkedIn job link', () => {
    assert.equal(withoutMailTokens(alert(1)), 'https://www.linkedin.com/jobs/view/4483975935/');
  });

  it('leaves every other link alone', () => {
    const other = 'https://jobs.lever.co/acme/1?lever-source=x';
    assert.equal(withoutMailTokens(other), other);
    assert.equal(withoutMailTokens('https://www.linkedin.com/feed/?x=1'), 'https://www.linkedin.com/feed/?x=1');
  });
});
