import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boardPick, boardReasonText } from './pages/board-offers';
import { allowedAttempt } from '../starter-packs/resolve';
import { findCompany } from '../starter-packs/catalog';
import { measuredCatalog } from '../starter-packs/markets';

test('a reason reads as the measured count, the place and, with titles picked, the fields', () => {
  assert.equal(boardReasonText({ kind: 'roles_in', country: 'IL', roles: 6, remote: 0 }), '6 roles in Israel');
  assert.equal(boardReasonText({ kind: 'remote_in', country: 'IL', remote: 1 }), '1 remote role in Israel');
  assert.equal(boardReasonText({ kind: 'remote_worldwide', roles: 40 }), '40 remote roles open worldwide');
  assert.match(boardReasonText({ kind: 'roles_in', country: 'IL', roles: 3, remote: 0, families: ['product'] }), /^3 roles in Product.* in Israel$/);
});

test('the pick a card posts is one the import route accepts from the catalog', () => {
  const board = measuredCatalog().find((b) => b.markets && b.markets.length > 0)!;
  const pick = boardPick({ board, reasons: [], searches: [], weight: 0, countries: 0 });
  const [segment, name, atsType, atsToken] = pick.split('|');
  const entry = findCompany(segment!, name!);
  assert.ok(entry && allowedAttempt(entry, atsType!, atsToken!));
});
