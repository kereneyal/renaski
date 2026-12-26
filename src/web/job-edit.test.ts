import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// @ts-expect-error — plain JS with no declaration file; the shape is asserted below.
const loaded = import('./public/job-edit.mjs') as Promise<{ formSnapshot: (e: [string, unknown][]) => string; isDirty: (a: string, b: string) => boolean }>;

describe('job edit: the unsaved-changes guard', () => {
  it('reads the same values as clean and a typed change as dirty', async () => {
    const mod = await loaded;
    const a = mod.formSnapshot([['title', 'QA'], ['countries', 'US']]);
    assert.equal(mod.isDirty(a, mod.formSnapshot([['title', 'QA'], ['countries', 'US']])), false);
    assert.equal(mod.isDirty(a, mod.formSnapshot([['title', 'Lead QA'], ['countries', 'US']])), true);
  });

  it('ignores the page base and the two boxes, which are not corrections', async () => {
    const mod = await loaded;
    const a = mod.formSnapshot([['base', '1'], ['title', 'QA']]);
    assert.equal(mod.isDirty(a, mod.formSnapshot([['base', '2'], ['recalc', '1'], ['confirm', '1'], ['title', 'QA']])), false);
  });
});
