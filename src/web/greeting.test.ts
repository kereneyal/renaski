import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTypedName, dayPart, firstNameOf, greeting, greetingName, hourIn } from './greeting';

test('the day is cut into morning, noon, afternoon and evening', () => {
  assert.equal(dayPart(5), 'morning');
  assert.equal(dayPart(11), 'morning');
  assert.equal(dayPart(12), 'noon');
  assert.equal(dayPart(13), 'noon');
  assert.equal(dayPart(14), 'afternoon');
  assert.equal(dayPart(17), 'afternoon');
  assert.equal(dayPart(18), 'evening');
  assert.equal(dayPart(23), 'evening');
  assert.equal(dayPart(2), 'evening');
});

test('the hour is read on the dashboard zone clock, not UTC', () => {
  const at = new Date('2026-12-23T06:30:00Z');
  assert.equal(hourIn(at, 'Asia/Jerusalem'), 8);
  assert.equal(hourIn(at, 'UTC'), 6);
  assert.equal(hourIn(at, 'America/New_York'), 1);
});

test('a resume name line gives its first name', () => {
  assert.equal(firstNameOf('Dana Levi'), 'Dana');
  assert.equal(firstNameOf('  DANA   LEVI '), 'Dana');
  assert.equal(firstNameOf('דנה לוי'), 'דנה');
  assert.equal(firstNameOf('Олена Коваль'), 'Олена');
  assert.equal(firstNameOf("Jean-Luc O'Neill"), 'Jean-Luc');
  assert.equal(firstNameOf('McKenzie Smith'), 'McKenzie');
});

test('a line that does not read as a name gives no name: no guessing', () => {
  for (const line of [null, '', 'Curriculum Vitae', 'RESUME', 'קורות חיים', 'dana@example.com', 'Tel: 054-1234567',
    'Senior Engineer | Tel Aviv', 'J. Smith', 'Software engineer with ten years of experience in payments and banking']) {
    assert.equal(firstNameOf(line), null, String(line));
  }
});

test('a typed name wins over the resume, and an empty one goes back to it', () => {
  assert.equal(greetingName('Dana', 'Danush'), 'Dana');
  assert.equal(greetingName(null, 'Dana'), 'Dana');
  assert.equal(greetingName(null, null), null);
  assert.equal(cleanTypedName('  Dana  '), 'Dana');
  assert.equal(cleanTypedName('   '), null);
  assert.equal(cleanTypedName('123'), null);
  assert.equal(cleanTypedName('x'.repeat(80))?.length, 40);
});

test('the greeting names the person, or greets without a name', () => {
  assert.equal(greeting('morning', 'Dana'), 'Good morning, Dana');
  assert.equal(greeting('evening', null), 'Good evening');
});
