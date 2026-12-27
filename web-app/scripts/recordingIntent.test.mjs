import assert from 'node:assert/strict';
import test from 'node:test';
import { confirmsIntent, mergeIntent, remainingIntent } from '../src/lib/recordingDrafts.js';

const start = mergeIntent(null, { cameras: { a: { enabled: true, label: 'A' } } }, true);
const status = { enabled: false, cameras: [{ name: 'a', enabled: true }] };
const saved = { enabled: false, cameras: { a: { enabled: true } } };

test('only coherent paired reads can settle a camera start', () => {
  assert(confirmsIntent(start, status, saved));
  for (const stale of [{ enabled: false, cameras: [] }, { ...status, enabled: true },
    { ...status, cameras: [...status.cameras, ...status.cameras] },
    { ...status, cameras: [{ name: 'a', enabled: false }] }]) {
    assert(!confirmsIntent(start, stale, saved));
  }
  assert(!confirmsIntent(start, { enabled: false, cameras: [{ name: 'a', enabled: false }] },
    { enabled: false, cameras: { a: { enabled: false } } }));
});

test('an explicit camera stop does not clear an unresolved master start or schedule', () => {
  const master = mergeIntent(start, { enabled: true }, true);
  const stop = mergeIntent(master, { cameras: { a: { enabled: false } } }, false);
  assert.equal(stop.enabled, true);
  assert.equal(stop.cameras.a.enabled, false);
  const patch = { mode: 'scheduled', periods: [{ days: [1], start: '08:00', end: '22:00' }] };
  const plan = mergeIntent(null, { cameras: { a: patch } }, true);
  assert(!confirmsIntent(plan, status, saved));
  assert(confirmsIntent(plan, status, { ...saved, cameras: { a: { enabled: true, ...patch } } }));
});

test('master stop is independent of a missing retention update', () => {
  const intent = mergeIntent(null, { enabled: false, retention_days: 14 }, true);
  const rest = remainingIntent(intent, status, { ...saved, retention_days: 7 });
  assert.deepEqual(rest, { retention_days: 14, unknown: true, cameras: {} });
  assert.equal(remainingIntent(rest, status, { ...saved, retention_days: 14 }), null);
});

test('confirmed camera stop does not acknowledge missing audio', () => {
  const stop = mergeIntent(start, { cameras: { a: { enabled: false, audio: true } } }, true);
  const rest = remainingIntent(stop, { enabled: false, cameras: [{ name: 'a', enabled: false }] },
    { enabled: false, cameras: { a: { enabled: false } } });
  assert.deepEqual(rest.cameras.a, { audio: true });
});

test('saving all day replaces an earlier unresolved weekly plan, not a switch', () => {
  const plan = mergeIntent(start, { cameras: { a: { mode: 'scheduled', periods: [] } } }, true);
  const changed = mergeIntent(plan, { cameras: { a: { mode: 'all' } } }, false);
  assert.deepEqual(changed.cameras.a, { enabled: true, mode: 'all' });
  assert(confirmsIntent(changed, status, saved));
});

test('correcting global settings cannot discard a missing plan or start', () => {
  const plan = { mode: 'scheduled', periods: [{ days: [1], start: '08:00', end: '22:00' }] };
  const intent = mergeIntent(null, { enabled: true, cameras: { a: plan }, max_bytes: 0 }, true);
  const rest = remainingIntent(intent, status, { ...saved, max_bytes: 0 });
  assert.deepEqual(rest.cameras.a, plan);
  assert.equal(rest.enabled, true);
  assert(!('max_bytes' in rest));
});
