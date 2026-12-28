import assert from 'node:assert/strict';
import { isValidDateStr, parseDT } from '../server/util.js';

assert.equal(isValidDateStr('2026-02-31'), false);
assert.equal(isValidDateStr('2026-04-31'), false);
assert.equal(isValidDateStr('2026-13-01'), false);
assert.equal(isValidDateStr('2026-00-10'), false);
assert.equal(isValidDateStr('2024-02-29'), true);
assert.equal(isValidDateStr('2025-02-29'), false);
assert.equal(isValidDateStr('2000-02-29'), true);
assert.equal(isValidDateStr('1900-02-29'), false);
assert.equal(isValidDateStr('2026-12-31'), true);
assert.equal(parseDT('2026-02-31T10:00:00'), null);
assert.ok(parseDT('2024-02-29T23:59:59'));
console.log('PASS strict calendar validation and leap-day boundaries.');
