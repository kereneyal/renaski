import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { catalogFamilies, catalogTitles, nameIn } from '../job-titles/catalog';
import { titleSearchText } from './pages/title-picker';

// The browser copy ships as a static ES module; node loads it the same way.
// @ts-expect-error — plain JS with no declaration file.
const loaded = import('./public/title-picker.mjs') as Promise<{
  normalizeQuery: (s: string) => string;
  rowMatches: (q: string, h: string) => boolean;
  rankRows: (q: string, rows: { id: string; label: string; search: string }[], limit?: number) => { id: string }[];
}>;

/** The rows the page draws, as the browser module reads them. */
const rows = (locale: string) =>
  catalogTitles().map((x) => {
    const family = catalogFamilies().find((f) => f.id === x.family)!;
    return { id: x.id, label: nameIn(x.names, locale), search: titleSearchText(x, nameIn(family.names, locale)) };
  });

describe('the title search in the browser', async () => {
  const mod = await loaded;
  it('finds a canonical title first', () => {
    assert.equal(mod.rankRows('product man', rows('en'))[0]?.id, 'product-manager');
  });

  it('finds a title through a variation or an abbreviation', () => {
    const ids = mod.rankRows('vice president of product', rows('en')).map((r) => r.id);
    assert.ok(ids.includes('vp-product'));
    assert.ok(mod.rankRows('ciso', rows('en')).some((r) => r.id === 'chief-information-security-officer'));
  });

  it('finds a field', () => {
    assert.ok(mod.rankRows('cybersecurity', rows('en')).length > 3);
  });

  it('reads Hebrew, gershayim and points', () => {
    assert.equal(mod.rankRows('מנהל מוצר', rows('he'))[0]?.id, 'product-manager');
    assert.ok(mod.rankRows('סמנכ"ל מוצר', rows('he')).some((r) => r.id === 'vp-product'));
    assert.equal(mod.normalizeQuery('Résumé  Writer'), 'resume writer');
  });

  it('an empty query holds nothing', () => {
    assert.equal(mod.rowMatches('  ', 'Product Manager'), false);
    assert.deepEqual(mod.rankRows('', rows('en')), []);
  });
});
