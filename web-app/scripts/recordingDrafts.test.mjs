import test from 'node:test';
import assert from 'node:assert/strict';
import { blocksRecordingStart, dropSavedDrafts, rejectsWrite } from '../src/lib/recordingDrafts.js';

test('pending schedule protects only cameras that could start', () => {
  const saved = { a: { enabled: true }, b: { enabled: false } };
  const changes = { mode: 'scheduled' };
  assert.equal(blocksRecordingStart({ a: changes }, saved), true);
  assert.equal(blocksRecordingStart({ a: null, b: changes }, saved), false);
  assert.equal(blocksRecordingStart({ b: changes }, saved, [{ name: 'b', enabled: true }]), true);
  assert.equal(blocksRecordingStart({ a: changes, b: null }, saved), true);
  assert.equal(blocksRecordingStart({ a: null, b: null }, saved), false);
});

test('deterministic rejections never count as unknown writes', () => {
  for (const status of [400, 401, 403]) {
    assert.equal(rejectsWrite(Object.assign(new Error('denied'), { status }), { enabled: true }), true);
  }
  const conflict = Object.assign(new Error('dir'), { status: 409, gatewayError: true });
  assert.equal(rejectsWrite(conflict, { dir: '/x' }), true);
  assert.equal(rejectsWrite(conflict, { cameras: { a: { enabled: true } } }), false);
  assert.equal(rejectsWrite({ status: 409 }, { dir: '/x' }), false);
  assert.equal(rejectsWrite(Object.assign(new Error('boom'), { status: 500 }), { dir: '/x' }), false);
  assert.equal(rejectsWrite(new Error('timeout'), { enabled: true }), false);
  assert.equal(rejectsWrite(undefined, { enabled: true }), false);
});

test('saving a plan settles only the matching camera draft', () => {
  const plans = { a: { mode: 'scheduled', periods: [] }, b: { mode: 'all', periods: [] } };
  const next = dropSavedDrafts(plans, { a: { mode: 'scheduled', periods: [], label: 'A' }, b: { audio: true } });
  assert.deepEqual(next, { b: plans.b });
  assert.equal(plans.a.mode, 'scheduled', 'input map is not mutated');
  assert.equal(dropSavedDrafts(plans, { b: { enabled: true } }), plans, 'non-plan edits keep drafts');
  assert.equal(dropSavedDrafts(null, { a: { mode: 'all' } }), null);
});
