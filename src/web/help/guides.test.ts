import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { GUIDES, GUIDE_CATEGORIES, guideById, findGuide, guidesInCategory } from './guides';
import { searchGuides, filterGuides, isGuideCategory } from './help-search';
import {
  discoverProductFeatures,
  mapWorkflowScenario,
  buildTutorialScript,
  formatWebVtt,
  validateGuideQuality,
  validateAllGuides,
} from './tutorial-pipeline';

const publicDir = join(process.cwd(), 'src/web/public');

function assetDiskPath(webPath: string): string {
  const rel = webPath.replace(/^\/static\//, '/');
  return join(publicDir, rel);
}

/** Tutorial media is not part of this repository; where it is present, all of it has to be. */
const MEDIA = existsSync(join(publicDir, 'help'));

test('every guide has a unique id, a known category, a screen link, valid assets and deep steps', () => {
  assert.ok(GUIDES.length >= 9);
  const ids = new Set<string>();
  for (const g of GUIDES) {
    assert.ok(!ids.has(g.id), `duplicate guide id ${g.id}`);
    ids.add(g.id);
    assert.ok(GUIDE_CATEGORIES.includes(g.category), `unknown category on ${g.id}`);
    assert.ok(g.title.length > 0 && g.summary.length > 0, `empty title/summary on ${g.id}`);
    assert.ok(g.steps.length >= 5, `fewer than 5 steps on ${g.id}`);
    for (const s of g.steps) {
      assert.ok(s.title.length > 0, `empty step title in ${g.id}`);
      assert.ok(s.text.length > 0, `empty step text in ${g.id}`);
      assert.ok(s.detail.length > 0, `empty step detail in ${g.id}`);
      assert.ok(s.uiPath.length > 0, `empty step uiPath in ${g.id}`);
      if (s.href) assert.ok(s.href.startsWith('/'), `bad href ${s.href} in ${g.id}`);
      if (MEDIA && s.image) {
        assert.ok(existsSync(assetDiskPath(s.image)), `missing step image ${s.image} in ${g.id}`);
      }
    }
    if (MEDIA && g.image) {
      assert.ok(existsSync(assetDiskPath(g.image)), `missing guide image ${g.image} in ${g.id}`);
    }
    if (MEDIA && g.video) {
      assert.ok(existsSync(assetDiskPath(g.video.src)), `missing video ${g.video.src} in ${g.id}`);
      assert.ok(existsSync(assetDiskPath(g.video.poster)), `missing poster ${g.video.poster} in ${g.id}`);
      assert.ok(existsSync(assetDiskPath(g.video.captions)), `missing captions ${g.video.captions} in ${g.id}`);
      assert.ok(g.video.chapters.length >= 3, `fewer than 3 chapters in ${g.id}`);
      const vttText = readFileSync(assetDiskPath(g.video.captions), 'utf8');
      assert.ok(vttText.startsWith('WEBVTT\n'), `invalid VTT header in ${g.video.captions}`);
      const cueMatches = [...vttText.matchAll(/(\d{2}):(\d{2}):(\d{2})\.000\s+-->\s+(\d{2}):(\d{2}):(\d{2})\.000/g)];
      assert.ok(cueMatches.length >= g.steps.length, `too few VTT cues in ${g.video.captions}`);
      let prevEnd = 0;
      for (const m of cueMatches) {
        const start = Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
        const end = Number(m[4]) * 3600 + Number(m[5]) * 60 + Number(m[6]);
        assert.ok(start >= prevEnd, `non-monotonic VTT cue start (${start} < ${prevEnd}) in ${g.video.captions}`);
        assert.ok(end > start, `empty VTT cue (${start} -> ${end}) in ${g.video.captions}`);
        prevEnd = end;
      }
      assert.equal(prevEnd, g.video.durationSeconds, `VTT end (${prevEnd}s) must match video durationSeconds (${g.video.durationSeconds}s) in ${g.id}`);
    }
  }
});

test('every guide passes Help Center 2.0 quality validation', () => {
  const reports = validateAllGuides(GUIDES);
  for (const r of reports) {
    assert.deepEqual(r.issues, [], `Guide ${r.guideId} failed validation: ${r.issues.join('; ')}`);
    assert.equal(r.valid, true);
  }
  const single = validateGuideQuality(GUIDES[0]!);
  assert.equal(single.valid, true);
});

test('a guide is found by id, and listed by category across all 5 categories', () => {
  assert.equal(guideById('tour')?.title, 'A tour of the five areas');
  assert.equal(findGuide('tailor-resume')?.kind, 'complete-workflow');
  assert.equal(guideById('nope'), undefined);
  for (const cat of GUIDE_CATEGORIES) {
    const list = guidesInCategory(cat);
    assert.ok(list.length >= 1, `expected at least 1 guide in category ${cat}`);
    assert.ok(list.every((g) => g.category === cat));
  }
});

test('tutorial pipeline discovers features, maps scenarios, and formats WebVTT captions', () => {
  const features = discoverProductFeatures();
  assert.ok(features.length >= 8);

  const benchmark = guideById('tailor-resume');
  assert.ok(benchmark);
  const scenario = mapWorkflowScenario(benchmark);
  assert.equal(scenario.guideId, 'tailor-resume');
  assert.ok(scenario.routeSequence.includes('/target'));

  const script = buildTutorialScript(benchmark);
  assert.equal(script.targetResolution.width, 1920);
  assert.equal(script.targetResolution.height, 1080);
  assert.ok(script.minUiFrameOccupancyPct >= 85);
  assert.ok(script.scenes.length >= 5);
  assert.ok(script.cues.length >= 10);

  const vtt = formatWebVtt(script.cues);
  assert.ok(vtt.startsWith('WEBVTT\n'));
  assert.ok(vtt.includes('-->'));
});

test('search matches title, summary, steps, troubleshooting and filters by category', () => {
  assert.equal(searchGuides(GUIDES, '').length, GUIDES.length);
  assert.ok(searchGuides(GUIDES, 'board').some((g) => g.id === 'add-track-job'));
  assert.ok(searchGuides(GUIDES, 'salary').some((g) => g.id === 'set-up-search'));
  assert.ok(searchGuides(GUIDES, 'tailor resume').some((g) => g.id === 'tailor-resume'));
  assert.ok(searchGuides(GUIDES, 'minimum salary').some((g) => g.id === 'set-up-search'));
  assert.ok(searchGuides(GUIDES, 'speakapp').some((g) => g.id === 'interview-practice'));
  assert.ok(searchGuides(GUIDES, 'verified claims').some((g) => g.id === 'career-master-claims'));
  assert.ok(searchGuides(GUIDES, 'star').some((g) => g.id === 'storytelling-star'));
  assert.equal(searchGuides(GUIDES, 'salary wizardzzz').length, 0);
  assert.equal(searchGuides(GUIDES, 'zzzznותמ').length, 0);

  assert.equal(isGuideCategory('interviews'), true);
  assert.equal(isGuideCategory('invalid'), false);
  const interviewGuides = filterGuides(GUIDES, { category: 'interviews' });
  assert.ok(interviewGuides.length >= 2);
  assert.ok(interviewGuides.every((g) => g.category === 'interviews'));
});
