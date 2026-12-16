import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectLicenseText, evaluateLicense, parseExpression } from './licenses';

test('licences: permissive ids are allowed, and OR takes the best alternative we may use', () => {
  assert.equal(evaluateLicense('MIT').status, 'allowed');
  const dual = evaluateLicense('(MIT OR GPL-3.0-or-later)');
  assert.equal(dual.status, 'allowed');
  assert.deepEqual(dual.applies, ['MIT']);
  assert.equal(evaluateLicense('BSD-3-Clause OR GPL-2.0-only').status, 'allowed');
});

test('licences: AND needs every term, so the worst one decides', () => {
  assert.equal(evaluateLicense('(MIT AND Zlib)').status, 'allowed');
  assert.equal(evaluateLicense('MIT AND LGPL-2.1-or-later').status, 'review');
  assert.equal(evaluateLicense('MIT AND GPL-3.0-only').status, 'denied');
});

test('licences: weak copyleft, exceptions and non-SPDX licences are reviewed, never passed', () => {
  assert.equal(evaluateLicense('LGPL-2.1-or-later').status, 'review');
  assert.equal(evaluateLicense('GPL-2.0-only WITH Classpath-exception-2.0').status, 'review');
  assert.equal(evaluateLicense('krb5').status, 'review');
  assert.match(evaluateLicense('LGPL-2.1-or-later').reason, /review/);
});

test('licences: strong copyleft and no grant are denied', () => {
  for (const id of ['GPL-3.0-only', 'AGPL-3.0-or-later', 'SSPL-1.0', 'UNLICENSED']) assert.equal(evaluateLicense(id).status, 'denied', id);
});

test('licences: nothing, "MIT*", "SEE LICENSE IN x" and an unlisted id are unknown, not allowed', () => {
  for (const raw of [undefined, '', 'MIT*', 'SEE LICENSE IN LICENSE.md', 'Totally-Made-Up-1.0', '(MIT']) assert.equal(evaluateLicense(raw).status, 'unknown', String(raw));
});

test('licences: the expression parser reads nesting and rejects junk', () => {
  assert.deepEqual(parseExpression('A AND (B OR C)'), { kind: 'and', terms: [{ kind: 'id', id: 'A' }, { kind: 'or', terms: [{ kind: 'id', id: 'B' }, { kind: 'id', id: 'C' }] }] });
  assert.throws(() => parseExpression('A OR'));
  assert.throws(() => parseExpression('A B'));
});

test('licences: a licence file is named only by its unmistakable sentences', () => {
  const mit = 'MIT License\n\nCopyright (c) 2017 X\n\nPermission is hereby granted, free of charge, to any person obtaining a copy of this software ... THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY';
  assert.equal(detectLicenseText(mit), 'MIT');
  assert.equal(detectLicenseText('Redistribution and use in source and binary forms, with or without modification, are permitted provided that ... Neither the name of the X'), 'BSD-3-Clause');
  assert.equal(detectLicenseText('All rights reserved. Do what you like.'), null);
});
