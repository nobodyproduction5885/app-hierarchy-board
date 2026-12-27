import test from 'node:test';
import assert from 'node:assert/strict';
import { readableChoices } from '../react/choice-labels.mjs';

test('readable choices retain exact identity and only disambiguate duplicate names', () => {
  const entries = [{ id: 'first', label: 'Same' }, { id: 'other', label: 'Unique' }, { id: 'last', label: 'Same' }];
  assert.deepEqual(readableChoices(entries), [
    { value: 'first', label: 'Same · first' }, { value: 'other', label: 'Unique' }, { value: 'last', label: 'Same · last' },
  ]);
  assert.equal(entries[0].label, 'Same');
});

test('path and rename changes never retarget a destination identity', () => {
  assert.deepEqual(readableChoices([{ id: 'stable', label: 'New parent / Renamed' }]), [
    { value: 'stable', label: 'New parent / Renamed' },
  ]);
  assert.deepEqual(readableChoices([{ id: 'new-id', label: 'Old name' }]).map(item => item.value), ['new-id']);
});
