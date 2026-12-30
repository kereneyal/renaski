import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { anyBaseFilterReason, baseFilterReason, filterKey, type FilterableJob, type FilterProfile } from '../filter';
import { catalogFamilies, catalogTitle, catalogTitles, TITLE_CATALOG_VERSION, variationKey } from './catalog';
import { readTitleForm } from './form';
import { normalizeTitle, ownTitles, titleGate, variationStates, workableTitleMatching, type TitleSettings } from './gate';

const job = (title: string): FilterableJob => ({ title, location: '', workplace: 'UNKNOWN', countries: [], regions: [] });

const base: FilterProfile = {
  stackRequired: [],
  roleTypes: [],
  stackExclude: [],
  countries: [],
  regions: [],
  workplace: [],
  onsiteCities: [],
};

/** A search that picked catalog titles, saved at the current catalog version. */
function picked(ids: string[], over: Partial<FilterProfile> = {}): FilterProfile {
  return {
    ...base,
    roleTypes: ids.map((id) => catalogTitle(id)!.title),
    titleIds: ids,
    titleMatching: 'strict',
    titleCatalogVersion: TITLE_CATALOG_VERSION,
    ...over,
  };
}

const passes = (title: string, profile: FilterProfile): boolean => baseFilterReason(job(title), profile) === null;

describe('the catalog', () => {
  it('has stable, unique ids, a known family each, and covers every family the plan names', () => {
    const ids = catalogTitles().map((t) => t.id);
    assert.equal(new Set(ids).size, ids.length);
    const families = new Set(catalogFamilies().map((f) => f.id));
    assert.equal(families.size, 22);
    for (const t of catalogTitles()) assert.ok(families.has(t.family), t.id);
    for (const f of families) assert.ok(catalogTitles().some((t) => t.family === f), f);
  });

  it('carries Hebrew names and Hebrew variations', () => {
    const pm = catalogTitle('product-manager')!;
    assert.equal(pm.names.he, 'מנהל מוצר');
    assert.ok(pm.variations.some((v) => v.lang === 'he' && v.text === 'מנהלת מוצר'));
  });

  it('holds an ambiguous abbreviation off by default', () => {
    const states = variationStates(catalogTitle('chief-product-officer')!, picked(['chief-product-officer']));
    assert.deepEqual(states.map((s) => [s.text, s.active]), [['CPO', false]]);
  });
});

describe('Flexible: what every search did before the catalog', () => {
  const legacy: FilterProfile = { ...base, stackRequired: ['php', 'laravel'], roleTypes: ['backend', 'team lead'] };

  it('admits a role type or a core skill, as before', () => {
    assert.equal(passes('Senior Backend Engineer', legacy), true);
    assert.equal(passes('Laravel Developer', legacy), true);
    assert.equal(passes('Team Leader, Payments', legacy), true);
    assert.equal(passes('Frontend Engineer', legacy), false);
  });

  it('reads a stored search with no mode as flexible, and keeps its filter key', () => {
    assert.equal(titleGate('PHP Developer', legacy).mode, 'flexible');
    assert.equal(filterKey(legacy), filterKey({ ...legacy, titleMatching: 'flexible', titleIds: [], titleCatalogVersion: 0 }));
  });

  it('a blank search admits everything, in every mode', () => {
    for (const titleMatching of ['flexible', 'strict', 'all']) assert.equal(passes('Anything at all', { ...base, titleMatching }), true);
  });
});

describe('Strict', () => {
  it('core skills alone never let a posting through', () => {
    const p: FilterProfile = { ...base, stackRequired: ['python'], roleTypes: ['data engineer'], titleMatching: 'strict' };
    assert.equal(passes('Python Developer', p), false);
    assert.equal(passes('Python Developer', { ...p, titleMatching: 'flexible' }), true);
    assert.equal(passes('Senior Data Engineer', p), true);
  });

  it('a strict search with skills and no title admits nothing', () => {
    assert.equal(passes('Python Developer', { ...base, stackRequired: ['python'], titleMatching: 'strict' }), false);
  });

  it('admits a picked title through an approved variation', () => {
    const p = picked(['director-of-product']);
    const r = titleGate('Product Director, Payments', p);
    assert.equal(r.pass, true);
    assert.deepEqual(r.hit, { kind: 'catalog', titleId: 'director-of-product', term: 'Product Director', variation: true });
    assert.equal(passes('Director of Product Management', p), true);
    assert.equal(passes('Director, Product', p), true);
  });

  it('never widens to a related profession', () => {
    assert.equal(passes('Product Marketing Manager', picked(['product-manager'])), false);
    assert.equal(passes('Product Analyst', picked(['director-of-product'])), false);
    assert.equal(passes('Software Engineer', picked(['engineering-manager'])), false);
    assert.equal(passes('Software Engineering Manager', picked(['software-engineer'])), false);
    assert.equal(passes('Head of Product Marketing', picked(['head-of-product'])), false);
    assert.equal(passes('VP of Product Marketing', picked(['vp-product'])), false);
  });

  it('holds seniority apart', () => {
    assert.equal(passes('Junior Product Manager', picked(['senior-product-manager'])), false);
    assert.equal(passes('Senior Product Manager', picked(['product-manager'])), false);
    assert.equal(passes('Lead Product Manager', picked(['product-manager'])), false);
    assert.equal(passes('Senior Product Manager', picked(['senior-product-manager'])), true);
    assert.equal(passes('Sr. Product Manager, Growth', picked(['senior-product-manager'])), true);
    assert.equal(passes('Product Manager II', picked(['product-manager'])), true);
    const why = titleGate('Senior Product Manager', picked(['product-manager'])).turnedDown;
    assert.ok(why.some((d) => d.reason === 'seniority' || d.reason === 'specific'));
  });

  it('the most specific title wins, unless that one is picked too', () => {
    const r = titleGate('Technical Product Manager', picked(['product-manager']));
    assert.equal(r.pass, false);
    assert.deepEqual(r.turnedDown[0], { titleId: 'product-manager', term: 'Product Manager', reason: 'specific', by: 'technical-product-manager' });
    assert.equal(passes('Technical Product Manager', picked(['product-manager', 'technical-product-manager'])), true);
  });

  it('reads no broad substring', () => {
    assert.equal(passes('Chief Product Officer', picked(['product-owner'])), false);
    assert.equal(passes('CPOs Wanted', picked(['chief-product-officer'])), false);
    assert.equal(passes('Recruitment Coordinator', picked(['recruiter'])), false);
  });

  it('reads capitals, punctuation, Unicode and Hebrew', () => {
    const p = picked(['product-manager', 'vp-product']);
    assert.equal(passes('PRODUCT MANAGER', p), true);
    assert.equal(passes('Product-Manager (Remote)', p), true);
    assert.equal(passes('Ｐｒｏｄｕｃｔ Ｍａｎａｇｅｒ', p), true);
    assert.equal(passes('Vice-President of Product', p), true);
    assert.equal(passes('דרוש/ה מנהל/ת מוצר לחברת פינטק', p), true);
    assert.equal(passes('מנהלת מוצר', p), true);
    assert.equal(passes('סמנכ"ל מוצר', p), true);
    assert.equal(passes('סמנכ״לית מוצר', p), true);
    assert.equal(passes('מנהל מוצר בכיר', p), false);
    assert.equal(passes('מנהל מוצר בכיר', picked(['senior-product-manager'])), true);
  });

  it('a variation turned off no longer counts, and an ambiguous one counts once turned on', () => {
    const off = picked(['director-of-product'], { titleVariationsOff: [variationKey('director-of-product', 'Product Director')] });
    assert.equal(passes('Product Director', off), false);
    assert.equal(passes('CPO', picked(['chief-product-officer'])), false);
    assert.equal(passes('CPO', picked(['chief-product-officer'], { titleVariationsOn: [variationKey('chief-product-officer', 'CPO')] })), true);
  });

  it('takes the person’s own variation of a title as written', () => {
    const p = picked(['product-manager'], { titleVariationsExtra: ['product-manager:Product Lead Payments'] });
    assert.equal(passes('Product Lead Payments', p), true);
  });

  it('keeps the person’s own titles on their free-text rule', () => {
    const p: FilterProfile = { ...picked(['product-manager']), roleTypes: ['Product Manager', 'growth lead'] };
    assert.deepEqual(ownTitles(p), ['growth lead']);
    assert.equal(passes('Growth Leader', p), true);
  });
});

describe('Import all titles', () => {
  it('opens the title gate and keeps every other one', () => {
    const p: FilterProfile = { ...base, roleTypes: ['product manager'], stackExclude: ['intern'], dealBreakers: ['on-call'], titleMatching: 'all' };
    assert.equal(passes('Warehouse Associate', p), true);
    assert.equal(baseFilterReason(job('Marketing Intern'), p), 'excluded');
    assert.equal(baseFilterReason({ ...job('Ops Engineer'), description: 'Weekly on call rotation' }, p), 'dealBreaker');
  });
});

describe('several running searches', () => {
  it('a strict search never overrules a flexible one', () => {
    const strict = picked(['product-manager']);
    const flexible: FilterProfile = { ...base, stackRequired: ['python'], roleTypes: [] };
    assert.equal(anyBaseFilterReason(job('Python Developer'), [strict, flexible]), null);
    assert.equal(anyBaseFilterReason(job('Python Developer'), [strict]), 'title');
  });
});

describe('the editor’s fields', () => {
  const stored: TitleSettings = { stackRequired: [], roleTypes: ['backend'] };

  it('writes the canonical names into the target roles and keeps the typed ones', () => {
    const f = readTitleForm({ titleMatching: 'strict', titleIds: ['product-manager', 'nope'], roleTypes: 'backend\nProduct Manager' }, stored);
    assert.deepEqual(f.titleIds, ['product-manager']);
    assert.deepEqual(f.roleTypes, ['Product Manager', 'backend']);
    assert.equal(f.titleMatching, 'strict');
    assert.equal(f.titleCatalogVersion, TITLE_CATALOG_VERSION);
  });

  it('keeps the stored mode when the form sends none, and never links a typed title by itself', () => {
    const f = readTitleForm({ roleTypes: 'Product Manager' }, stored);
    assert.equal(f.titleMatching, 'flexible');
    assert.deepEqual(f.titleIds, []);
    assert.deepEqual(f.roleTypes, ['Product Manager']);
  });

  it('records a variation box against its default', () => {
    const shown = [variationKey('chief-product-officer', 'CPO'), variationKey('director-of-product', 'Product Director')];
    const f = readTitleForm(
      { titleIds: ['chief-product-officer', 'director-of-product'], titleVariationShown: shown, titleVariation: [shown[0]] },
      { ...stored, titleIds: ['chief-product-officer', 'director-of-product'], titleCatalogVersion: TITLE_CATALOG_VERSION },
    );
    assert.deepEqual(f.titleVariationsOn, [shown[0]]);
    assert.deepEqual(f.titleVariationsOff, [shown[1]]);
  });

  it('reads the person’s own variations per title', () => {
    const f = readTitleForm({ titleIds: ['product-manager'], 'titleExtra.product-manager': 'Product Lead Payments, PM Payments' }, stored);
    assert.deepEqual(f.titleVariationsExtra, ['product-manager:Product Lead Payments', 'product-manager:PM Payments']);
  });

  it('falls back to flexible when strict would be left with skills alone', () => {
    assert.equal(workableTitleMatching('strict', { roleTypes: [] }), 'flexible');
    assert.equal(workableTitleMatching('strict', { roleTypes: ['qa'] }), 'strict');
  });
});

describe('normalizeTitle', () => {
  it('folds the forms a posting title arrives in', () => {
    assert.equal(normalizeTitle('  Director,  Product | Remote '), 'director product remote');
    assert.equal(normalizeTitle('מנהל/ת מוצר'), 'מנהל מוצר');
    assert.equal(normalizeTitle('סמנכ״ל'), 'סמנכ"ל');
  });
});

describe('another discipline after a subject-ending title (ADR 1078, Windows acceptance JOB-003)', () => {
  /** The search the acceptance test ran: seven product leadership titles, strict. */
  const productLeadership = picked([
    'senior-product-manager',
    'lead-product-manager',
    'principal-product-manager',
    'group-product-manager',
    'director-of-product',
    'head-of-product',
    'vp-product',
  ]);

  it('turns away Product Design, Product Marketing and Product Operations leadership', () => {
    for (const title of [
      'Director, Product Design',
      'Director of Product Design',
      'Director, Product Marketing',
      'Director, Product Operations',
      'Director, Product Analytics',
      'VP, Product Design',
      'VP Product Marketing',
      'Head of Product Design',
      'Senior Product Designer',
    ]) {
      assert.equal(passes(title, productLeadership), false, title);
    }
  });

  it('names the discipline that turned the match down', () => {
    const verdict = titleGate('Director, Product Design', productLeadership);
    assert.equal(verdict.pass, false);
    assert.ok(verdict.turnedDown.some((d) => d.titleId === 'director-of-product' && d.reason === 'discipline' && d.by === 'design'));
  });

  it('reads a field after a comma or a dash as the product\'s domain, not another discipline', () => {
    for (const title of ['Head of Product, Security', 'Director of Product, Data Platform', 'VP Product - Data', 'Director, Product (Analytics)']) {
      assert.equal(passes(title, productLeadership), true, title);
    }
  });

  it('keeps the legitimate variations of the picked titles', () => {
    for (const title of [
      'Director of Product',
      'Director, Product',
      'Director of Product Management',
      'Director, Product Management',
      'Product Director',
      'Head of Product',
      'Head of Product Management',
      'VP Product',
      'VP of Product',
      'Vice President, Product',
      'Senior Product Manager',
      'Senior Product Manager, Payments',
      'Lead Product Manager - Growth',
      'Group Product Manager',
      'Director of Product, Payments',
      'VP Product & Engineering',
    ]) {
      assert.equal(passes(title, productLeadership), true, title);
    }
  });

  it('never guards a title that ends in a role noun: what follows is its domain', () => {
    assert.equal(passes('Senior Product Manager, Data', productLeadership), true);
    assert.equal(passes('Senior Product Manager Design Systems', productLeadership), true);
  });

  it('keeps the person\'s own words for a title as written', () => {
    const own = picked(['director-of-product'], { titleVariationsExtra: [`${variationKey('director-of-product', 'Director, Product Design')}`] });
    // An extra variation is the person's own: unguarded, it admits what they typed.
    assert.equal(titleGate('Director, Product Design', own).pass, true);
  });
});

describe('Hebrew construct forms in the security family (catalog v2)', () => {
  it('a search saved now matches "חוקר אבטחת מידע" and its siblings', () => {
    const profile = picked(['security-researcher', 'penetration-tester']);
    assert.equal(passes('חוקר אבטחת מידע', profile), true);
    assert.equal(passes('חוקרת אבטחת מידע', profile), true);
    assert.equal(passes('בודק חוסן', profile), true);
  });

  it('a search saved against v1 is not broadened until the person ticks the new forms', () => {
    const v1 = picked(['security-researcher'], { titleCatalogVersion: 1 });
    assert.equal(passes('חוקר אבטחת מידע', v1), false);
    const states = variationStates(catalogTitle('security-researcher')!, v1);
    assert.equal(states.find((s) => s.text === 'חוקר אבטחת מידע')?.active, false);
  });
});
