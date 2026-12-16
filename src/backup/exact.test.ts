import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { hasUnsafeInteger, quoteIdent, rowsQuery, selectList } from './exact';

describe('exact integers in the backup (BigInt defect)', () => {
  it('reads a bigint column as a number when safe and as its exact digits when not', () => {
    const sql = selectList([{ name: 'id', type: 'bigint' }]);
    assert.match(sql, /BETWEEN -9007199254740991 AND 9007199254740991/);
    assert.match(sql, /THEN to_json\(t\."id"\) ELSE to_json\(t\."id"::text\) END\) AS "id"/);
  });

  it('leaves every other column exactly as read before', () => {
    assert.equal(selectList([{ name: 'title', type: 'text' }, { name: 'n', type: 'integer' }]), 't."title", t."n"');
  });

  it('builds one JSON array per table, never filtered', () => {
    const sql = rowsQuery('job', [{ name: 'id', type: 'bigint' }]);
    assert.match(sql, /^SELECT COALESCE\(json_agg\(r\), '\[\]'::json\) AS rows FROM \(SELECT .+ FROM "job" t\) r$/);
    assert.throws(() => rowsQuery('empty', []), /no columns/);
  });

  it('doubles an inner quote in an identifier', () => {
    assert.equal(quoteIdent('a"b'), '"a""b"');
  });

  it('finds an integer past the safe range at any depth, and no other number', () => {
    assert.equal(hasUnsafeInteger([{ id: 9007199254740991 }]), false);
    assert.equal(hasUnsafeInteger([{ id: 9007199254740992 }]), true);
    assert.equal(hasUnsafeInteger({ a: { b: [-9223372036854775808] } }), true);
    assert.equal(hasUnsafeInteger([{ price: 12.5, s: '9007199254740993', n: null }]), false);
  });
});
