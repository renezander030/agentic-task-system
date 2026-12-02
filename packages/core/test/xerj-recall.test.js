import test from 'node:test';
import assert from 'node:assert/strict';
import { score, percentile } from '../bench/xerj-recall.js';

test('xerj pack scorer reports recall at 1, 5 and 10 and MRR@10', () => {
  const ten = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8', 'x9'];
  const result = score([
    { gold: 'a', top: ['a', 'b'] },
    { gold: 'a', top: ['b', 'c', 'a'] },
    { gold: 'a', top: [...ten, 'a'] },
    { gold: 'a', top: ['b'] },
  ]);
  assert.equal(result.recall1, 1 / 4);
  assert.equal(result.recall5, 2 / 4);
  assert.equal(result.recall10, 3 / 4);
  assert.equal(result.mrr10, (1 + 1 / 3 + 1 / 10) / 4);
  assert.throws(() => score([]), /empty/);
});

test('percentile uses nearest rank', () => {
  const samples = [5, 1, 4, 2, 3, 10, 9, 8, 7, 6];
  assert.equal(percentile(samples, 50), 5);
  assert.equal(percentile(samples, 95), 10);
  assert.equal(percentile([7], 50), 7);
  assert.throws(() => percentile([], 50), /no latency/);
});
