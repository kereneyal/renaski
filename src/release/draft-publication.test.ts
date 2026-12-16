import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LIVE_REFUSED_EXIT, liveRequests } from '../signing/live-refusal';
import type { StagedFile } from './artifact-set';
import { draftDifferences, draftPlan, publishToDraft, type Publication, type ReleaseHost, type RemoteAsset, type RemoteRelease } from './draft-publication';

// The draft publication model: every file to a draft, the draft read back, publish only on an exact set.
// The host is a fake in memory; nothing here reaches a network.

const file = (name: string, n: number): StagedFile => ({ name, bytes: n, sha256: String(n % 10).repeat(64) });
const FILES = [file('ffmpeg-source.tar.gz', 1), file('libiconv-1.19.tar.gz', 2), file('Renaski-9.9.9-arm64.dmg', 3), file('Renaski-9.9.9-x64.dmg', 4), file('release-manifest.json', 5)];
const pub = (over: Partial<Publication> = {}): Publication => ({ tag: 'v9.9.9', title: 'Renaski 9.9.9', files: FILES, complete: true, publishable: true, ...over });

/** A host that keeps a release and its assets in memory, records every call, and fails where it is told to. */
class FakeHost implements ReleaseHost {
  release: RemoteRelease | null = null;
  assets: RemoteAsset[] = [];
  calls: string[] = [];
  failOn = new Set<string>();
  /** Bytes the host stores instead of the ones sent (a corrupted upload). */
  corrupt = new Set<string>();
  /** Accepts an upload and stores nothing (a silently missing upload). */
  drop = new Set<string>();
  async findRelease(): Promise<RemoteRelease | null> {
    this.calls.push('find');
    return this.release;
  }
  async createDraft(): Promise<RemoteRelease> {
    this.calls.push('create');
    this.release = { id: 'r1', draft: true };
    return this.release;
  }
  async listAssets(): Promise<RemoteAsset[]> {
    this.calls.push('list');
    return this.assets.map((a) => ({ ...a }));
  }
  async upload(_id: string, f: StagedFile): Promise<void> {
    this.calls.push(`upload ${f.name}`);
    if (this.failOn.has(f.name)) throw new Error(`the host refused ${f.name}`);
    if (this.drop.has(f.name)) return;
    this.assets.push({ name: f.name, bytes: f.bytes, sha256: this.corrupt.has(f.name) ? '9'.repeat(64) : f.sha256 });
  }
  async publish(): Promise<void> {
    this.calls.push('publish');
    this.release = { ...this.release!, draft: false };
  }
}

test('draft publication: a complete release set goes to a draft, is read back, then is published', async () => {
  const host = new FakeHost();
  const r = await publishToDraft(pub(), host, { publish: true });
  assert.equal(r.state, 'published');
  assert.deepEqual(r.uploaded, FILES.map((f) => f.name));
  assert.deepEqual(draftDifferences(FILES, host.assets), []);
  assert.deepEqual(host.calls.slice(0, 3), ['find', 'create', 'list']);
  assert.equal(host.calls.at(-1), 'publish');
  assert.equal(host.calls.at(-2), 'list', 'the draft is read back right before publishing');
});

test('draft publication: a failure in the middle leaves an unpublished draft, and a retry uploads only what is missing', async () => {
  const host = new FakeHost();
  host.failOn.add('Renaski-9.9.9-arm64.dmg');
  const first = await publishToDraft(pub(), host, { publish: true });
  assert.equal(first.state, 'draft-incomplete');
  assert.match(first.problems.join('|'), /the host refused Renaski-9\.9\.9-arm64\.dmg; the draft was left unpublished/);
  assert.equal(host.release!.draft, true);
  assert.ok(!host.calls.includes('publish'));
  // Retry: the two files already there with the same bytes are kept, not sent again; nothing is uploaded twice.
  host.failOn.clear();
  host.calls = [];
  const retry = await publishToDraft(pub(), host, { publish: true });
  assert.equal(retry.state, 'published');
  assert.deepEqual(retry.kept, ['ffmpeg-source.tar.gz', 'libiconv-1.19.tar.gz']);
  assert.deepEqual(retry.uploaded, ['Renaski-9.9.9-arm64.dmg', 'Renaski-9.9.9-x64.dmg', 'release-manifest.json']);
  assert.ok(!host.calls.includes('create'), 'the existing draft is reused');
  // A third run on the published release changes nothing.
  host.calls = [];
  const again = await publishToDraft(pub(), host, { publish: true });
  assert.equal(again.state, 'refused');
  assert.match(again.problems.join('|'), /already public: nothing was changed/);
  assert.deepEqual(host.calls, ['find']);
});

test('draft publication: a file of the same name with other bytes on the draft is never replaced, and nothing is published', async () => {
  const host = new FakeHost();
  host.release = { id: 'r1', draft: true };
  host.assets = [{ name: 'libiconv-1.19.tar.gz', bytes: 2, sha256: '8'.repeat(64) }];
  const r = await publishToDraft(pub(), host, { publish: true });
  assert.equal(r.state, 'draft-incomplete');
  assert.match(r.problems.join('|'), /libiconv-1\.19\.tar\.gz is already on the draft with other bytes: it is not replaced/);
  assert.ok(!host.calls.some((c) => c.startsWith('upload') || c === 'publish'));
  assert.equal(host.assets[0]!.sha256, '8'.repeat(64));
  // A file on the draft that is not in the set stops it too.
  const extra = new FakeHost();
  extra.release = { id: 'r1', draft: true };
  extra.assets = [{ name: 'stray.dmg', bytes: 1, sha256: '1'.repeat(64) }];
  assert.match((await publishToDraft(pub(), extra, { publish: true })).problems.join('|'), /stray\.dmg is on the draft and not in the set/);
});

test('draft publication: an upload the host lost or stored differently is found on read-back, and publish is not called', async () => {
  const lost = new FakeHost();
  lost.drop.add('Renaski-9.9.9-x64.dmg');
  const r1 = await publishToDraft(pub(), lost, { publish: true });
  assert.equal(r1.state, 'draft-incomplete');
  assert.match(r1.problems.join('|'), /Renaski-9\.9\.9-x64\.dmg is not on the draft/);
  assert.ok(!lost.calls.includes('publish'));
  const bad = new FakeHost();
  bad.corrupt.add('ffmpeg-source.tar.gz');
  const r2 = await publishToDraft(pub(), bad, { publish: true });
  assert.match(r2.problems.join('|'), /ffmpeg-source\.tar\.gz on the draft is not the set's file/);
  assert.ok(!bad.calls.includes('publish'));
});

test('draft publication: an incomplete set, a rehearsal, or a set naming a file twice is refused before the host is asked anything', async () => {
  for (const [p, why] of [
    [pub({ complete: false }), /not complete and exact: nothing was uploaded/],
    [pub({ publishable: false }), /not a release: it may not be published/],
    [pub({ files: [...FILES, FILES[0]!] }), /names a file twice/],
  ] as const) {
    const host = new FakeHost();
    const r = await publishToDraft(p, host, { publish: true });
    assert.equal(r.state, 'refused');
    assert.match(r.problems.join('|'), why);
    assert.deepEqual(host.calls, []);
  }
  // A rehearsal may fill a fake draft without publishing; publish is still never called.
  const host = new FakeHost();
  const r = await publishToDraft(pub({ publishable: false }), host, { publish: false });
  assert.equal(r.state, 'draft-complete');
  assert.ok(!host.calls.includes('publish'));
  // A host that answers with a public release on create is not uploaded to.
  const odd = new FakeHost();
  odd.createDraft = async () => ({ id: 'r1', draft: false });
  assert.match((await publishToDraft(pub(), odd, { publish: true })).problems.join('|'), /was not created as a draft/);
});

test('draft publication: the plan lists every file and says when it would refuse', () => {
  const plan = draftPlan(pub()).join('\n');
  for (const f of FILES) assert.ok(plan.includes(f.name));
  assert.match(plan, /publish only then, as a separate, approved live step/);
  assert.match(draftPlan(pub({ complete: false })).join('\n'), /REFUSED/);
  assert.match(draftPlan(pub({ publishable: false })).join('\n'), /NOT PUBLISHABLE/);
});

test('draft publication: on the command line every upload or publish flag is still refused before anything runs, and the artifact-set flags are not', () => {
  for (const flag of ['--upload', '--publish', '--publish-draft', '--release-draft', '--distribute', '--UPLOAD=yes']) assert.deepEqual(liveRequests(['--artifact-set', '--check', 'x', flag]), [flag], flag);
  assert.deepEqual(liveRequests(['--artifact-set', '--out', 'x', '--sources', 'y', '--arch-run', 'arm64=r', '--check', 'z']), []);
  assert.equal(LIVE_REFUSED_EXIT, 3);
});
