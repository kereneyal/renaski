import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { ATTESTATION_SUBJECTS, CHROMIUM_REVIEW_DOC, attestationGates, attestationPassed, attestationRecordProblems, attestationState, parseAttestations, passedAttestationProblems, type AttestationRecord } from './attestations';
import { FAKE_SUBJECTS, fakeFacts, passedRecordFor } from './fake-io';

const record = fs.readFileSync(path.resolve(__dirname, '..', '..', 'desktop', 'release-gates.json'), 'utf8');

test('attestations: the record lists exactly the attestation gates, and this repository passes none', () => {
  const r = parseAttestations(record);
  assert.deepEqual(attestationRecordProblems(r), []);
  assert.deepEqual(r.attestations.map((a) => a.id).sort(), attestationGates().map((g) => g.id).sort());
  assert.ok(r.attestations.every((a) => a.status === 'open' && !attestationPassed(r, a.id)), 'a pass belongs to one exact release and is kept with its evidence');
});

test('attestations: a machine gate cannot be attested, a gate cannot be deleted, and a pass needs who, when and evidence', () => {
  const base = JSON.parse(record) as { attestations: Record<string, unknown>[] };
  const withMachine = parseAttestations(JSON.stringify({ ...base, attestations: [...base.attestations, { id: 'signing-verified', status: 'passed', by: 'Someone', on: '2026-11-25', evidence: 'looked fine to me', subject: {} }] }));
  assert.match(attestationRecordProblems(withMachine).join('|'), /machine gate/);
  const deleted = parseAttestations(JSON.stringify({ ...base, attestations: base.attestations.slice(1) }));
  assert.match(attestationRecordProblems(deleted).join('|'), /identity-final is missing/);
  assert.throws(() => parseAttestations(JSON.stringify({ ...base, attestations: [{ id: 'identity-final', status: 'passed' }] })));
  const unknown = parseAttestations(JSON.stringify({ ...base, attestations: [...base.attestations, { id: 'made-up', status: 'open' }] }));
  assert.match(attestationRecordProblems(unknown).join('|'), /not a gate/);
  const twice = parseAttestations(JSON.stringify({ ...base, attestations: [...base.attestations, base.attestations[0]] }));
  assert.match(attestationRecordProblems(twice).join('|'), /twice/);
});

const DMG = '8d3b6e9a2c5f18b4e7a0d3c6f9b2e5a8d1c4f7b0e3a6d9c2f5b8e1a4d7c0f3b6';
const one = (r: AttestationRecord, id: string) => {
  const a = r.attestations.find((x) => x.id === id);
  if (!a || a.status !== 'passed') throw new Error(id);
  return a;
};

test('attestations: every attestation gate says what it is about, and a pass about exactly the facts now holds for a release', () => {
  assert.deepEqual(attestationGates().map((g) => g.id).sort(), Object.keys(ATTESTATION_SUBJECTS).sort());
  const r = passedRecordFor(DMG);
  const facts = fakeFacts({ subjects: { ...FAKE_SUBJECTS, notarizedDmgSha256: DMG } });
  for (const g of attestationGates()) assert.deepEqual(passedAttestationProblems(one(r, g.id), facts), [], g.id);
  assert.equal(attestationState(r, 'chromium-cve', facts).passed, true);
  // A rehearsal does not hold it to anything.
  assert.equal(attestationState(r, 'chromium-cve').passed, true);
});

test('attestations: a review of another version, identifier, icon or image is stale for this one', () => {
  const r = passedRecordFor(DMG);
  const facts = (over: object) => fakeFacts({ subjects: { ...FAKE_SUBJECTS, notarizedDmgSha256: DMG, ...over } });
  assert.match(passedAttestationProblems(one(r, 'chromium-cve'), facts({ electronVersion: '45.5.0' })).join('|'), /electronVersion 45.4.1, and the build has 45.5.0: it is stale/);
  assert.match(passedAttestationProblems(one(r, 'openssl-review'), facts({ opensslVersion: '3.5.10' })).join('|'), /stale/);
  assert.match(passedAttestationProblems(one(r, 'legal-edb'), facts({ postgresVersion: '16.17' })).join('|'), /stale/);
  assert.match(passedAttestationProblems(one(r, 'legal-lgpl'), facts({ postgresVersion: '16.17' })).join('|'), /stale/);
  assert.match(passedAttestationProblems(one(r, 'identity-final'), facts({ bundleId: 'io.example.other' })).join('|'), /stale/);
  assert.match(passedAttestationProblems(one(r, 'icon-rights'), facts({ iconSha256: 'f'.repeat(64) })).join('|'), /stale/);
  assert.match(passedAttestationProblems(one(r, 'clean-user-install'), facts({ notarizedDmgSha256: 'a'.repeat(64) })).join('|'), /stale/);
  // A fact the build cannot state is not a pass.
  assert.match(passedAttestationProblems(one(r, 'openssl-review'), fakeFacts({ subjects: { bundleId: 'x' } })).join('|'), /not known for this build/);
});

test('attestations: the OpenSSL review binds every copy the package ships, and the engines the second one is linked into', () => {
  const r = passedRecordFor(DMG);
  const facts = (over: object) => fakeFacts({ subjects: { ...FAKE_SUBJECTS, notarizedDmgSha256: DMG, ...over } });
  const pass = one(r, 'openssl-review');
  assert.deepEqual(Object.keys(pass.subject).sort(), ['libcryptoCanonicalSha256', 'libcryptoSha256', 'libsslCanonicalSha256', 'libsslSha256', 'opensslVersion', 'postgresArchiveSha256', 'postgresVersion']);
  assert.deepEqual(passedAttestationProblems(pass, facts({})), []);
  // A pass in the shape before the digests were pinned (EDB's version alone) does not hold.
  const edbOnly = { ...pass, subject: { opensslVersion: FAKE_SUBJECTS.opensslVersion } };
  assert.match(passedAttestationProblems(edbOnly, facts({})).join('|'), /must say exactly what it is about/);
  // Each fact moving makes it stale: the version, either library's digest, the PostgreSQL version or its archive.
  assert.match(passedAttestationProblems(pass, facts({ opensslVersion: '3.5.10' })).join('|'), /opensslVersion 3\.5\.9, and the build has 3\.5\.10: it is stale/);
  assert.match(passedAttestationProblems(pass, facts({ libsslSha256: 'e'.repeat(64) })).join('|'), /libsslSha256 .* stale/);
  assert.match(passedAttestationProblems(pass, facts({ libcryptoSha256: 'e'.repeat(64) })).join('|'), /libcryptoSha256 .* stale/);
  assert.match(passedAttestationProblems(pass, facts({ libsslCanonicalSha256: 'e'.repeat(64) })).join('|'), /libsslCanonicalSha256 .* stale/);
  assert.match(passedAttestationProblems(pass, facts({ libcryptoCanonicalSha256: 'e'.repeat(64) })).join('|'), /libcryptoCanonicalSha256 .* stale/);
  assert.match(passedAttestationProblems(pass, facts({ postgresVersion: '16.17' })).join('|'), /postgresVersion .* stale/);
  assert.match(passedAttestationProblems(pass, facts({ postgresArchiveSha256: 'e'.repeat(64) })).join('|'), /postgresArchiveSha256 .* stale/);
  // A build whose records do not pin the libraries cannot be checked, so it never holds.
  const unbound = fakeFacts({ subjects: { ...FAKE_SUBJECTS, notarizedDmgSha256: DMG, libsslSha256: undefined, libcryptoSha256: undefined, libsslCanonicalSha256: undefined, libcryptoCanonicalSha256: undefined } });
  assert.match(passedAttestationProblems(pass, unbound).join('|'), /libsslSha256 is not known for this build/);
  assert.equal(attestationState(r, 'openssl-review', unbound).passed, false);
  // The review it cites, the commit it reviewed and the runtime evidence are part of the pass.
  const bare = (evidence: string) => ({ ...pass, evidence });
  assert.match(passedAttestationProblems(bare(`reviewed at commit ${'a'.repeat(40)}: loopback only, ssl = off, pg_stat_ssl = false`), facts({})).join('|'), /does not cite its review/);
  assert.match(passedAttestationProblems(bare(`docs/desktop-release/openssl-review.md, loopback only, ssl = off, pg_stat_ssl = false`), facts({})).join('|'), /does not name the commit/);
  assert.match(passedAttestationProblems(bare(`docs/desktop-release/openssl-review.md at ${'a'.repeat(40)}`), facts({})).join('|'), /does not carry the runtime evidence/);
  assert.match(passedAttestationProblems(bare(`docs/desktop-release/openssl-review.md at ${'a'.repeat(40)}: loopback only, ssl = on, pg_stat_ssl = false`), facts({})).join('|'), /runtime evidence/);
});

test('attestations: a pass must name exactly its subject, no more and no less', () => {
  const r = passedRecordFor(DMG);
  const facts = fakeFacts({ subjects: { ...FAKE_SUBJECTS, notarizedDmgSha256: DMG } });
  assert.match(passedAttestationProblems({ ...one(r, 'chromium-cve'), subject: {} }, facts).join('|'), /must say exactly what it is about \(electronVersion\), and says nothing/);
  assert.match(passedAttestationProblems({ ...one(r, 'chromium-cve'), subject: { electronVersion: '45.4.1', postgresVersion: '16.16' } }, facts).join('|'), /must say exactly/);
});

test('attestations: future, old, simulated and contradicted passes are refused', () => {
  const r = passedRecordFor(DMG);
  const facts = fakeFacts({ subjects: { ...FAKE_SUBJECTS, notarizedDmgSha256: DMG } });
  assert.match(passedAttestationProblems({ ...one(r, 'legal-edb'), on: '2026-12-01' }, facts).join('|'), /future/);
  assert.match(passedAttestationProblems({ ...one(r, 'chromium-cve'), on: '2026-10-01' }, facts).join('|'), /55 days old; this review holds for 30/);
  assert.deepEqual(passedAttestationProblems({ ...one(r, 'legal-edb'), on: '2026-10-01' }, facts), [], 'a legal review lasts a year');
  assert.match(passedAttestationProblems({ ...one(r, 'legal-edb'), on: 'someday' }, facts).join('|'), /impossible date/);
  assert.match(passedAttestationProblems({ ...one(r, 'legal-edb'), by: 'Synthetic reviewer' }, facts).join('|'), /names a fixture/);
  assert.match(passedAttestationProblems({ ...one(r, 'clean-user-install'), evidence: 'simulated install on a dry run' }, facts).join('|'), /names a fixture/);
  assert.match(passedAttestationProblems({ ...one(r, 'identity-final'), subject: { bundleId: 'local.renaski.desktop' } }, fakeFacts({ subjects: { ...FAKE_SUBJECTS, bundleId: 'local.renaski.desktop' } })).join('|'), /local-QA identifier final/);
  assert.match(passedAttestationProblems(one(r, 'identity-final'), fakeFacts({ readiness: ['identity: the bundle identifier is still a local one'] })).join('|'), /identity record contradicts it/);
  assert.match(passedAttestationProblems(one(r, 'icon-rights'), fakeFacts({ readiness: ['icon: the package still carries the stock icon'] })).join('|'), /icon record contradicts it/);
  assert.match(passedAttestationProblems({ ...one(r, 'icon-rights'), id: 'not-a-gate' }, facts).join('|'), /no subject rule/);
  assert.match(attestationState(r, 'chromium-cve', fakeFacts({ today: '2027-01-30' })).why ?? '', /does not hold/);
});

test('attestations: the record format refuses a pass without a subject and any field it does not know', () => {
  const base = JSON.parse(record) as Record<string, unknown> & { attestations: Record<string, unknown>[] };
  assert.throws(() => parseAttestations(JSON.stringify({ ...base, attestations: [{ id: 'chromium-cve', status: 'passed', by: 'A. Reviewer', on: '2026-11-25', evidence: 'the triage notes' }] })));
  assert.throws(() => parseAttestations(JSON.stringify({ ...base, attestations: [{ id: 'chromium-cve', status: 'open', passedBy: 'x' }] })));
  assert.throws(() => parseAttestations(JSON.stringify({ ...base, format: 'renaski-release-attestations/2' })));
});

test('attestations: chromium-cve no longer holds when the Electron moves, or when its evidence contradicts the subject or the build', () => {
  const pass = one(passedRecordFor(DMG, { ...FAKE_SUBJECTS, electronVersion: '45.6.1', chromiumVersion: '156.0.8078.129' }), 'chromium-cve');
  const at = (over: object) => fakeFacts({ subjects: { ...FAKE_SUBJECTS, electronVersion: '45.6.1', chromiumVersion: '156.0.8078.129', ...over }, today: pass.on });
  // Another Electron: stale.
  assert.match(passedAttestationProblems(pass, at({ electronVersion: '45.6.2' })).join('|'), /electronVersion 45\.6\.1, and the build has 45\.6\.2: it is stale/);
  assert.equal(attestationState(passedRecordFor(DMG, { ...FAKE_SUBJECTS, electronVersion: '45.6.1', chromiumVersion: '156.0.8078.129' }), 'chromium-cve', at({ electronVersion: '45.6.2' })).passed, false);
  // A build whose record binds another Chromium, or none.
  assert.match(passedAttestationProblems(pass, at({ chromiumVersion: '156.0.8078.130' })).join('|'), /names Chromium 156\.0\.8078\.129, and this build carries 156\.0\.8078\.130: it contradicts the build/);
  assert.match(passedAttestationProblems(pass, at({ chromiumVersion: undefined })).join('|'), /Chromium of this build is not known/);
  // Evidence that names another Electron than its subject, or none.
  assert.match(passedAttestationProblems({ ...pass, evidence: `${pass.evidence} Also seen in Electron 45.5.0.` }, at({})).join('|'), /names Electron 45\.5\.0, and it is about 45\.6\.1: it contradicts itself/);
  assert.match(passedAttestationProblems({ ...pass, evidence: pass.evidence.replaceAll('Electron 45.6.1', 'the pinned build') }, at({})).join('|'), /does not name Electron 45\.6\.1/);
  // A subject that moved without its evidence.
  assert.match(passedAttestationProblems({ ...pass, subject: { electronVersion: '45.6.2' } }, at({ electronVersion: '45.6.2' })).join('|'), /does not name Electron 45\.6\.2/);
  // Evidence that names another Chromium, none, or no review.
  assert.match(passedAttestationProblems({ ...pass, evidence: `${pass.evidence} Chromium 156.0.8078.109 was reviewed before.` }, at({})).join('|'), /names Chromium 156\.0\.8078\.109.*contradicts the build/);
  assert.match(passedAttestationProblems({ ...pass, evidence: pass.evidence.replaceAll('Chromium 156.0.8078.129', 'its Chromium') }, at({})).join('|'), /does not name Chromium 156\.0\.8078\.129/);
  assert.match(passedAttestationProblems({ ...pass, evidence: pass.evidence.replaceAll(CHROMIUM_REVIEW_DOC, 'the notes') }, at({})).join('|'), /does not name the review/);
});

test('legal-edb: an archive with another digest, an EDB approval claim, or no risk-acceptance wording is refused', () => {
  const pass = one(passedRecordFor(DMG), 'legal-edb');
  const facts = fakeFacts({ subjects: { ...FAKE_SUBJECTS, notarizedDmgSha256: DMG, postgresArchiveSha256: pass.subject.postgresArchiveSha256 as string, postgresVersion: '16.16' }, today: pass.on, readiness: [] });
  assert.deepEqual(passedAttestationProblems(pass, facts), []);
  assert.match(passedAttestationProblems(pass, { ...facts, subjects: { ...facts.subjects, postgresArchiveSha256: 'b'.repeat(64) } }).join('|'), /postgresArchiveSha256 .* stale/);
  assert.match(passedAttestationProblems({ ...pass, evidence: pass.evidence.replace('Owner Risk Acceptance', 'Review') }, facts).join('|'), /Owner Risk Acceptance/);
  assert.match(passedAttestationProblems({ ...pass, evidence: `${pass.evidence} EDB approved the distribution.` }, facts).join('|'), /claims EDB approved/);
  assert.match(passedAttestationProblems({ ...pass, evidence: pass.evidence.replace(/commercial/gi, 'later') }, facts).join('|'), /commercial/);
});

test('legal-lgpl: a pass is bound to the Electron, the FFmpeg and libiconv versions and both source archives of the build', () => {
  const pass = one(passedRecordFor('f'.repeat(64)), 'legal-lgpl');
  const facts = fakeFacts({ today: pass.on });
  assert.deepEqual(passedAttestationProblems(pass, facts), []);
  const ev = (evidence: string) => passedAttestationProblems({ ...pass, evidence }, facts).join('|');
  const S = FAKE_SUBJECTS;
  // Evidence that describes another build than the payload.
  assert.match(ev(`${pass.evidence} Earlier: Electron 45.5.0.`), /names Electron 45\.5\.0, and it is about 45\.4\.1: it contradicts itself/);
  assert.match(ev(pass.evidence.replaceAll(`Electron ${S.electronVersion}`, 'the pinned Electron')), /does not name Electron 45\.4\.1/);
  assert.match(ev(`${pass.evidence} FFmpeg git-2025-01-01-0000000000 was read too.`), /names FFmpeg git-2025-01-01-0000000000, and this build carries git-2026-01-01-invented/);
  assert.match(ev(pass.evidence.replaceAll(`FFmpeg ${S.ffmpegVersion}`, 'FFmpeg')), /does not name FFmpeg git-2026-01-01-invented/);
  assert.match(ev(`${pass.evidence} GNU libiconv 1.17 is older.`), /names libiconv 1\.17, and this build carries 1\.99/);
  assert.match(ev(pass.evidence.replaceAll(`libiconv ${S.libiconvVersion}`, 'libiconv')), /does not name libiconv 1\.99/);
  // The source on offer, by digest, and the commit reviewed.
  assert.match(ev(pass.evidence.replace(S.ffmpegSourceSha256, 'the archive')), /does not name the FFmpeg source archive by its SHA-256/);
  assert.match(ev(pass.evidence.replace(S.libiconvSourceSha256, 'the tarball')), /does not name the libiconv source archive by its SHA-256/);
  assert.match(ev(pass.evidence.replace('b'.repeat(40), 'main')), /does not name the commit it reviewed/);
  // A build whose pins are not known, or that moved its Electron or Postgres, does not hold.
  assert.match(passedAttestationProblems(pass, fakeFacts({ today: pass.on, subjects: { ...S, ffmpegSourceSha256: undefined } })).join('|'), /FFmpeg source archive of this build is not known/);
  assert.match(passedAttestationProblems(pass, fakeFacts({ today: pass.on, subjects: { ...S, libiconvVersion: undefined } })).join('|'), /libiconv of this build is not known/);
  assert.match(passedAttestationProblems(pass, fakeFacts({ today: pass.on, subjects: { ...S, electronVersion: '45.6.1' } })).join('|'), /it is stale/);
  assert.equal(attestationState(passedRecordFor('f'.repeat(64)), 'legal-lgpl', fakeFacts({ today: pass.on, subjects: { ...S, ffmpegVersion: 'git-2027-01-01-0000000000' } })).passed, false);
});
