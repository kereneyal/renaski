import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { AUTO_IMPORT_VERIFIED_SOURCES, canonicalSourceUrl, parseSourceMail, SOURCE_PARSER_VERSION, type SourceProvider } from './gmail-import-sources';
import type { MailLink } from './eml';

/* Synthetic message bodies in the layouts the parsers expect. Invented names, links and ids only. */

const parse = (provider: SourceProvider, text: string) => parseSourceMail(provider, { text, links: [] });
const parseLinks = (provider: SourceProvider, links: MailLink[], text = '') => parseSourceMail(provider, { text, links });
const link = (url: string, text: string, context = ''): MailLink => ({ url, text, context });
const only = (provider: SourceProvider, text: string) => {
  const result = parse(provider, text);
  assert.equal(result.ok, true);
  if (!result.ok) throw new Error('unexpected refusal');
  return result.postings;
};

describe('Indeed layout: "Title at Company - Location", then a viewjob link', () => {
  it('splits the company from the location when the layout is known: "Synthetic Works Ltd - Remote"', () => {
    const [p] = only('indeed', 'Senior Product Manager at Synthetic Works Ltd - Remote\nhttps://www.indeed.com/viewjob?jk=synthetic0001&utm_source=alert\n\nJob description\nA synthetic description line.\n');
    assert.equal(p!.title, 'Senior Product Manager');
    assert.equal(p!.company, 'Synthetic Works Ltd');
    assert.equal(p!.location, 'Remote');
    assert.equal(p!.url, 'https://www.indeed.com/viewjob?jk=synthetic0001');
  });

  it('a company with no location keeps the whole name and no location', () => {
    const [p] = only('indeed', 'Product Manager at Synthetic Works Ltd\nhttps://www.indeed.com/viewjob?jk=synthetic0002\n');
    assert.equal(p!.company, 'Synthetic Works Ltd');
    assert.equal(p!.location, null);
  });

  it('two separators are ambiguous: the company is not trusted and the location is not guessed', () => {
    const [p] = only('indeed', 'Product Manager at Synthetic - Works - Remote\nhttps://www.indeed.com/viewjob?jk=synthetic0003\n');
    assert.equal(p!.company, null);
    assert.equal(p!.location, null);
  });

  it('Unicode and punctuation in names survive as written (Hebrew company, dotted and apostrophe names)', () => {
    const [a] = only('indeed', 'מנהל מוצר at חברה סינתטית בע"מ - תל אביב\nhttps://www.indeed.com/viewjob?jk=synthetic0004\n');
    assert.equal(a!.title, 'מנהל מוצר');
    assert.equal(a!.company, 'חברה סינתטית בע"מ');
    assert.equal(a!.location, 'תל אביב');
    const [b] = only('indeed', "Engineer at O'Brien & Synthetic Co. - Berlin\nhttps://www.indeed.com/viewjob?jk=synthetic0005\n");
    assert.equal(b!.company, "O'Brien & Synthetic Co.");
  });

  it('a company name that is similar to another is kept exactly; the parser never merges or corrects it', () => {
    const [p] = only('indeed', 'Engineer at Synthetic Works - Remote\nhttps://www.indeed.com/viewjob?jk=synthetic0006\n');
    assert.equal(p!.company, 'Synthetic Works');
    assert.notEqual(p!.company, 'Synthetic Works Ltd');
  });
});

describe('LinkedIn layout: "Title at Company · Location", then a jobs/view link', () => {
  it('splits on the middle dot and canonicalises to the numeric job id', () => {
    const [p] = only('linkedin', 'Senior Product Manager at Synthetic Works Ltd · Remote\nhttps://www.linkedin.com/jobs/view/3456789012/?trackingId=abc&refId=xyz\n');
    assert.equal(p!.company, 'Synthetic Works Ltd');
    assert.equal(p!.location, 'Remote');
    assert.equal(p!.url, 'https://www.linkedin.com/jobs/view/3456789012');
  });

  it('a hyphen is not the LinkedIn separator, so "Synthetic - Works" stays one company', () => {
    const [p] = only('linkedin', 'Engineer at Synthetic - Works\nhttps://www.linkedin.com/jobs/view/3456789013\n');
    assert.equal(p!.company, 'Synthetic - Works');
    assert.equal(p!.location, null);
  });
});

describe('Himalayas layout: "Title at Company | Location", then a company job link', () => {
  it('splits on the bar and canonicalises to the company job path', () => {
    const [p] = only('himalayas', 'Product Manager at Synthetic Works Ltd | Remote\nhttps://himalayas.app/companies/synthetic-works/jobs/product-manager-1?ref=newsletter\n');
    assert.equal(p!.company, 'Synthetic Works Ltd');
    assert.equal(p!.location, 'Remote');
    assert.equal(p!.url, 'https://himalayas.app/companies/synthetic-works/jobs/product-manager-1');
  });
});

describe('canonical links: nothing is followed, and only identity parts survive', () => {
  const cases: [SourceProvider, string][] = [
    ['indeed', 'https://www.indeed.com/rc/clk?jk=synthetic0001'],
    ['indeed', 'https://www.indeed.com.evil.test/viewjob?jk=synthetic0001'],
    ['indeed', 'https://indeed.com.evil.test/viewjob?jk=synthetic0001'],
    ['indeed', 'http://www.indeed.com/viewjob?jk=synthetic0001'],
    ['indeed', 'https://user:pass@www.indeed.com/viewjob?jk=synthetic0001'],
    ['indeed', 'https://www.indeed.com:8443/viewjob?jk=synthetic0001'],
    ['indeed', 'https://www.indeed.com/viewjob?jk=x'],
    ['linkedin', 'https://www.linkedin.com/redirect?url=https://evil.test/'],
    ['linkedin', 'https://www.linkedin.com/comm/jobs/view/3456789012?redirect=https://evil.test/'],
    ['linkedin', 'https://www.linkedin.com/comm/jobs/view/12345'],
    ['linkedin', 'https://www.linkedin.com/comm/jobs/view/3456789012/extra'],
    ['indeed', 'https://www.indeed.com/rc/clk/abc?jk=synthetic0001&jk=synthetic0002'],
    ['indeed', 'https://www.indeed.com/rc/clk/abc?jk=bad!key'],
    ['indeed', 'https://www.indeed.com/rc/clk/abc?jk=synthetic0001&url=https://evil.test/'],
    ['indeed', 'http://www.indeed.com/rc/clk/abc?jk=synthetic0001'],
    ['linkedin', 'https://linkedin.com.evil.test/jobs/view/3456789012'],
    ['linkedin', 'https://evil.test/jobs/view/3456789012'],
    ['linkedin', 'https://lnkd.in/abcdef'],
    ['himalayas', 'https://himalayas.app.evil.test/companies/synthetic-works/jobs/pm-1'],
    ['himalayas', 'https://himalayas.app/redirect?to=https://evil.test/'],
    ['himalayas', 'https://192.0.2.10/companies/synthetic-works/jobs/pm-1'],
    ['himalayas', 'https://localhost/companies/synthetic-works/jobs/pm-1'],
    ['himalayas', 'javascript:alert(1)'],
  ];
  for (const [provider, raw] of cases) {
    it(`refuses ${provider} link: ${raw.slice(0, 60)}`, () => {
      assert.equal(canonicalSourceUrl(provider, raw), null);
    });
  }

  it('a redirect parameter on a viewjob link is dropped: the canonical link has only the job key', () => {
    assert.equal(canonicalSourceUrl('indeed', 'https://www.indeed.com/viewjob?jk=synthetic0001&redirect=https://evil.test/'), 'https://www.indeed.com/viewjob?jk=synthetic0001');
  });

  it('a link with a trailing full stop from the sentence is trimmed, not refused', () => {
    assert.equal(canonicalSourceUrl('indeed', 'https://www.indeed.com/viewjob?jk=synthetic0001.'), 'https://www.indeed.com/viewjob?jk=synthetic0001');
  });

  it('a posting with an unsafe link stays in the parse with url null: the planner refuses it, nothing is followed', () => {
    const [p] = only('indeed', 'Product Manager at Synthetic Works Ltd\nhttps://www.indeed.com/rc/clk?jk=synthetic0009\n');
    assert.equal(p!.url, null);
  });
});

describe('fail closed: a changed or unknown layout is never parsed into postings', () => {
  it('a board link with no line in the layout is PARSER_UNSUPPORTED', () => {
    const result = parse('indeed', 'Your alert is ready.\nhttps://www.indeed.com/viewjob?jk=synthetic0010\n');
    assert.deepEqual(result, { ok: false, reason: 'PARSER_UNSUPPORTED' });
  });

  it('a message with no board link at all has no postings and is not a failure', () => {
    assert.deepEqual(parse('linkedin', 'Nothing to see here at all.'), { ok: true, postings: [] });
  });

  it('a title line without the link next to it is not a posting', () => {
    assert.deepEqual(only('himalayas', 'Product Manager at Synthetic Works Ltd | Remote\nsome other line\n'), []);
  });

  it('the description is only the lines after this posting\'s own link, up to the next link', () => {
    const text = [
      'Product Manager at Synthetic One Ltd | Remote',
      'https://himalayas.app/companies/synthetic-one/jobs/pm-1',
      'Description of posting one.',
      '',
      'Engineer at Synthetic Two Ltd | Berlin',
      'https://himalayas.app/companies/synthetic-two/jobs/eng-1',
      'Description of posting two.',
    ].join('\n');
    const [a, b] = only('himalayas', text);
    assert.equal(a!.description, 'Description of posting one.');
    assert.equal(b!.description, 'Description of posting two.');
  });
});

describe('versions: the parser version moved, and v1 layouts still parse the same way', () => {
  it('the version is gmail-sources-v4', () => {
    assert.equal(SOURCE_PARSER_VERSION, 'gmail-sources-v4');
  });

  it('a v1 line layout still yields the same posting under v2 (regression)', () => {
    const [p] = only('linkedin', 'Senior Product Manager at Synthetic Works Ltd · Remote\nhttps://www.linkedin.com/jobs/view/3456789012/?trackingId=abc\n');
    assert.equal(p!.url, 'https://www.linkedin.com/jobs/view/3456789012');
    assert.equal(p!.company, 'Synthetic Works Ltd');
  });
});

describe('v2 anchor layout: the link text is the title, the words after it name the employer', () => {
  it('Indeed: "Synthetic Works Ltd - Remote" after the anchor splits into company and location', () => {
    const r = parseLinks('indeed', [link('https://www.indeed.com/viewjob?jk=synthetic0101&from=alert', 'Senior Product Manager', 'Synthetic Works Ltd - Remote')]);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    const p = r.postings[0];
    assert.equal(p!.title, 'Senior Product Manager');
    assert.equal(p!.company, 'Synthetic Works Ltd');
    assert.equal(p!.location, 'Remote');
    assert.equal(p!.url, 'https://www.indeed.com/viewjob?jk=synthetic0101');
  });

  it('LinkedIn: two context segments are company and location', () => {
    const r = parseLinks('linkedin', [link('https://www.linkedin.com/jobs/view/3456789020/?refId=x', 'Engineer', 'Synthetic Works Ltd · Tel Aviv')]);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.postings[0]!.company, 'Synthetic Works Ltd');
    assert.equal(r.postings[0]!.location, 'Tel Aviv');
    assert.equal(r.postings[0]!.url, 'https://www.linkedin.com/jobs/view/3456789020');
  });

  it('Himalayas: a single segment with the bar splits company and location', () => {
    const r = parseLinks('himalayas', [link('https://himalayas.app/companies/synthetic-works/jobs/pm-2?utm=x', 'Product Manager', 'Synthetic Works Ltd | Remote')]);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.postings[0]!.company, 'Synthetic Works Ltd');
    assert.equal(r.postings[0]!.location, 'Remote');
  });

  it('a digest: each board link is its own posting, and the digest heading is not one', () => {
    const r = parseLinks('indeed', [
      link('https://www.indeed.com/search?q=synthetic', '3 new jobs for you', ''),
      link('https://www.indeed.com/viewjob?jk=synthetic0111', 'Product Manager', 'Synthetic One Ltd - Remote'),
      link('https://www.indeed.com/viewjob?jk=synthetic0112', 'Data Analyst', 'Synthetic Two Ltd - Berlin'),
      link('https://www.indeed.com/viewjob?jk=synthetic0113', 'Designer', 'Synthetic Three Ltd'),
    ]);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(r.postings.map((p) => p.title), ['Product Manager', 'Data Analyst', 'Designer']);
    assert.deepEqual(r.postings.map((p) => p.company), ['Synthetic One Ltd', 'Synthetic Two Ltd', 'Synthetic Three Ltd']);
    assert.equal(new Set(r.postings.map((p) => p.url)).size, 3);
  });

  it('a link already read from a text line is not repeated from the anchor list', () => {
    const text = 'Senior PM at Synthetic Works Ltd - Remote\nhttps://www.indeed.com/viewjob?jk=synthetic0121\n';
    const r = parseSourceMail('indeed', { text, links: [link('https://www.indeed.com/viewjob?jk=synthetic0121', 'Senior PM', 'Synthetic Works Ltd - Remote')] });
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.postings.length, 1);
  });

  it('a tracking link that cannot be made canonical stays a posting with url null, so the planner refuses it', () => {
    const r = parseLinks('indeed', [link('https://www.indeed.com/rc/clk?jk=synthetic0131&bb=x', 'Product Manager', 'Synthetic Works Ltd - Remote')]);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.postings[0]!.url, null);
  });

  it('a tracking link over http is never canonical, and stays url null', () => {
    const r = parseLinks('linkedin', [link('http://www.linkedin.com/comm/jobs/view/3456789021', 'Engineer', 'Synthetic Works Ltd · Remote')]);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.postings[0]!.url, null);
  });

  it('unexpected domains and unsafe schemes are not postings at all', () => {
    // A link to a foreign domain is not a board link: no posting, and not a layout failure either.
    assert.deepEqual(parseLinks('indeed', [link('https://www.indeed.com.evil.test/viewjob?jk=synthetic0141', 'Engineer', 'Synthetic Works Ltd - Remote')]), { ok: true, postings: [] });
    // Himalayas has no canonical shape: a message whose only link is unsafe is unsupported, never a posting.
    assert.deepEqual(parseLinks('himalayas', [link('javascript:alert(1)', 'Engineer', 'Synthetic Works Ltd | Remote')]), { ok: false, reason: 'PARSER_UNSUPPORTED' });
  });

  it('a board footer link (unsubscribe, help) is not a posting; a message of only footers is PARSER_UNSUPPORTED', () => {
    assert.deepEqual(parseLinks('linkedin', [link('https://www.linkedin.com/help/linkedin', 'Help center', '')]), { ok: false, reason: 'PARSER_UNSUPPORTED' });
    assert.deepEqual(parseLinks('linkedin', [link('https://www.linkedin.com/jobs/view/3456789022', 'Unsubscribe', '')]), { ok: false, reason: 'PARSER_UNSUPPORTED' });
  });

  it('ambiguous or missing employer fields: no company is guessed from a location, and no company from nothing', () => {
    const three = parseLinks('linkedin', [link('https://www.linkedin.com/jobs/view/3456789023', 'Engineer', 'Synthetic Works Ltd · Tel Aviv · Full time')]);
    assert.equal(three.ok && three.postings[0]!.company, null);
    const none = parseLinks('linkedin', [link('https://www.linkedin.com/jobs/view/3456789024', 'Engineer', '')]);
    assert.equal(none.ok && none.postings[0]!.company, null);
    assert.equal(none.ok && none.postings[0]!.location, null);
  });

  it('Hebrew title, RTL company and a hyphenated name survive as written', () => {
    const r = parseLinks('indeed', [link('https://www.indeed.com/viewjob?jk=synthetic0151', 'מנהל מוצר', 'חברה סינתטית בע"מ - תל אביב')]);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.postings[0]!.title, 'מנהל מוצר');
    assert.equal(r.postings[0]!.company, 'חברה סינתטית בע"מ');
    assert.equal(r.postings[0]!.location, 'תל אביב');
  });

  it('an empty or malformed anchor text is skipped, not turned into a title', () => {
    assert.deepEqual(parseLinks('indeed', [link('https://www.indeed.com/viewjob?jk=synthetic0161', '  ', 'Synthetic Works Ltd - Remote')]), { ok: false, reason: 'PARSER_UNSUPPORTED' });
  });

  it('the posting keeps only the fields the planner needs; the description is bounded', () => {
    const r = parseLinks('indeed', [link('https://www.indeed.com/viewjob?jk=synthetic0171', 'Engineer', 'x'.repeat(9000))]);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.deepEqual(Object.keys(r.postings[0]!).sort(), ['company', 'description', 'location', 'title', 'url']);
    assert.ok(r.postings[0]!.description.length <= 4000);
  });
});

describe('auto-import gate: no source is verified until its live layout passes', () => {
  it('AUTO_IMPORT_READY: only Indeed passed the live check; LinkedIn and Himalayas are preview-only', () => {
    assert.deepEqual([...AUTO_IMPORT_VERIFIED_SOURCES], ['indeed']);
  });
});

describe('v3: two measured click-through shapes, each with an exact allowlist', () => {
  it('LinkedIn /comm/jobs/view/<id>/ with the measured parameter names gives the canonical job link', () => {
    assert.equal(
      canonicalSourceUrl('linkedin', 'https://www.linkedin.com/comm/jobs/view/3456789012/?eid=synth&lipi=synth&midSig=synth&midToken=synth&otpToken=synth&refId=synth&trackingId=synth&trk=synth&trkEmail=synth'),
      'https://www.linkedin.com/jobs/view/3456789012',
    );
  });

  it('Indeed /rc/clk/<segment>?jk=<key> with the measured parameter names gives the viewjob link; the link is never followed', () => {
    assert.equal(
      canonicalSourceUrl('indeed', 'https://www.indeed.com/rc/clk/synthsegment?alid=synth&bb=synth&from=alert&jk=synthetic0201&qd=synth&rd=synth&tk=synth&tmtk=synth'),
      'https://www.indeed.com/viewjob?jk=synthetic0201',
    );
  });

  it('a LinkedIn comm link with an unmeasured parameter is not canonical', () => {
    assert.equal(canonicalSourceUrl('linkedin', 'https://www.linkedin.com/comm/jobs/view/3456789012/?utm_source=synth'), null);
  });

  it('an Indeed rc/clk link with an unmeasured parameter or two job keys is not canonical', () => {
    assert.equal(canonicalSourceUrl('indeed', 'https://www.indeed.com/rc/clk/seg?jk=synthetic0202&utm_source=x'), null);
    assert.equal(canonicalSourceUrl('indeed', 'https://www.indeed.com/rc/clk/seg?jk=synthetic0202&jk=synthetic0203'), null);
  });

  it('a measured LinkedIn comm posting with an unresolved employer is parsed with company null, so the planner refuses it', () => {
    const r = parseLinks('linkedin', [link('https://www.linkedin.com/comm/jobs/view/3456789013/?trackingId=synth', 'Engineer', '')]);
    assert.equal(r.ok, true);
    if (!r.ok) return;
    assert.equal(r.postings[0]!.company, null);
    assert.equal(r.postings[0]!.url, 'https://www.linkedin.com/jobs/view/3456789013');
  });

  it('Himalayas: a message whose only links are opaque tracking links yields no posting and is unsupported', () => {
    const links = [
      link('https://track.synthetic.test/a1/b2/c3/d4/e5', 'Product Manager', 'Synthetic Works Ltd | Remote'),
      link('https://track.synthetic.test/f6/g7/h8/i9/j0', 'Engineer', 'Synthetic Two Ltd | Berlin'),
    ];
    assert.deepEqual(parseLinks('himalayas', links), { ok: false, reason: 'PARSER_UNSUPPORTED' });
  });

  it('Himalayas: a direct canonical job link is still read', () => {
    const r = parseLinks('himalayas', [link('https://himalayas.app/companies/synthetic-works/jobs/pm-3', 'Product Manager', 'Synthetic Works Ltd | Remote')]);
    assert.equal(r.ok, true);
    if (r.ok) assert.equal(r.postings[0]!.url, 'https://himalayas.app/companies/synthetic-works/jobs/pm-3');
  });
});

describe('shared validation: non-job links, markup and malformed fields never become postings', () => {
  const job = (id: string) => `https://www.linkedin.com/jobs/view/${id}`;

  it('LinkedIn tracking, footer and widget links are not postings, so they reach no count', () => {
    const result = parseLinks('linkedin', [
      link('https://www.linkedin.com/comm/manage/alerts?trk=x', 'Manage job alerts'),
      link('https://www.linkedin.com/comm/premium?trk=y', 'Retry Premium for ₪0'),
      link('https://www.linkedin.com/redirect?url=https://evil.test/', 'Add widget'),
      link('https://www.linkedin.com/comm/jobs/search?trk=z', 'View jobs'),
      link(job('3456789012'), 'Director of Product - IL', 'Synthetic Works · Remote'),
    ]);
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.deepEqual(result.postings.map((p) => p.title), ['Director of Product - IL']);
  });

  it('a message with only non-job LinkedIn links is unsupported, not a posting', () => {
    const result = parseLinks('linkedin', [link('https://www.linkedin.com/comm/premium?trk=y', 'Retry Premium for ₪0')]);
    assert.deepEqual(result, { ok: false, reason: 'PARSER_UNSUPPORTED' });
  });

  it('a sentence where a title belongs is not a title, and its link is not a posting', () => {
    const result = parseLinks('linkedin', [
      link(job('3456789013'), 'Hi Synthetic, Synthetic Works is hiring for a Director of Product role. This is based on your alert for a search.', 'Synthetic Works · Remote'),
    ]);
    assert.equal(result.ok, false);
  });

  it('markup in a company is removed; a company that still looks like markup is unresolved, never kept', () => {
    const clean = parseLinks('linkedin', [link(job('3456789014'), 'Product Director, Bionics', '<b>Synthetic Works</b> · Remote')]);
    assert.equal(clean.ok && clean.postings[0]?.company, 'Synthetic Works');
    const messy = parseLinks('linkedin', [link(job('3456789015'), 'Product Director, Bionics', '<table role=presentation valign=top border=0')]);
    assert.equal(messy.ok && messy.postings[0]?.company, null);
    assert.ok(!JSON.stringify(messy).includes('<table'), 'no markup is kept');
  });

  it('a valid Indeed posting keeps its structured fields, and its description has no markup', () => {
    const [p] = only('indeed', 'Senior Product Manager at Synthetic Works Ltd - Remote\nhttps://www.indeed.com/viewjob?jk=synthetic0002\n\nA <i>synthetic</i> description line.');
    assert.equal(p!.title, 'Senior Product Manager');
    assert.equal(p!.company, 'Synthetic Works Ltd');
    assert.equal(p!.location, 'Remote');
    assert.ok(!p!.description.includes('<i>'));
  });

  it('the parser version changed, so a preview made with the old rules is stale', () => {
    assert.equal(SOURCE_PARSER_VERSION, 'gmail-sources-v4');
  });
});

