import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQualityOracle, compareMaterialEvidence } from './quality-report-oracle.mjs';
const obj = (type, attributes) => ({ classPath: `quality/${type}`, attributes });
test('computes fixed-point exposure across cycles, slots and aftermarket installations', () => {
  const source = { instances: [
    obj('batch', { batch_no: 'A', supplier_id: 'supplier:SUP-A' }),
    obj('batch', { batch_no: 'Z', supplier_id: 'supplier:SUP-B' }),
    obj('process_execution', { execution_id: 'e1', consumes_batch_no_1: 'batch:A', produces_batch_no: 'batch:B' }),
    obj('process_execution', { execution_id: 'e2', consumes_batch_no_2: 'batch:B', produces_batch_no: 'batch:C' }),
    obj('process_execution', { execution_id: 'e3', consumes_batch_no_1: 'batch:C', produces_batch_no: 'batch:A' }),
    obj('assembly_event', { assembly_id: 'a1', product_sn: 'product:P1', uses_batch_no_1: 'batch:A', uses_batch_no_4: 'batch:C' }),
    obj('assembly_event', { assembly_id: 'a2', product_sn: 'product:P2', uses_batch_no_1: 'batch:Z' }),
    obj('part_replacement_event', { replacement_id: 'r1', product_sn: 'product:P2', installs_batch_no: 'batch:C' }),
    obj('part_replacement_event', { replacement_id: 'r2', product_sn: 'product:P3', removes_batch_no: 'batch:B', installs_batch_no: 'batch:Z' }),
    obj('inspection_event', { product_sn: 'product:P4', batch_no: 'batch:A' }),
  ] };
  const expected = buildQualityOracle(source, 'SUP-A');
  assert.deepEqual(expected.frontiers, [1, 1, 1]);
  assert.deepEqual(expected.batches, ['A', 'B', 'C']);
  assert.deepEqual(expected.products, ['P1', 'P2']);
  assert.deepEqual(expected.removalProducts, ['P3']);
  assert.equal(expected.terminals.length, 3);
  assert.equal(expected.propagation.length, 3);
  assert.equal(compareMaterialEvidence(expected, expected).passed, true);
  const wrong = { ...expected, products: ['P1', 'P4'] };
  const result = compareMaterialEvidence(expected, wrong);
  assert.equal(result.passed, false);
  assert.deepEqual(result.products.missing, ['P2']);
  assert.deepEqual(result.products.extra, ['P4']);
});
test('rejects equal counts with different terminal identities and duplicated facts', () => {
  const expected = { batches: ['A'], products: ['P'], propagation: [], terminals: [{ event: 'a', product: 'P', batch: 'A', relation: 'uses_batch' }] };
  assert.equal(compareMaterialEvidence(expected, { ...expected, terminals: [{ ...expected.terminals[0], event: 'wrong' }] }).passed, false);
  const duplicated = compareMaterialEvidence(expected, { ...expected, terminals: [...expected.terminals, ...expected.terminals] });
  assert.equal(duplicated.passed, false);
  assert.equal(duplicated.terminals.duplicates, 1);
});
test('rejects a changed process identity even when reachability and totals match', () => {
  const expected = { batches: ['A', 'B'], products: ['P'], terminals: [],
    propagation: [{ event: 'e1', product: 'B', batch: 'A', relation: 'consumes_2' }] };
  const actual = { ...expected, propagation: [{ ...expected.propagation[0], event: 'e2' }] };
  const result = compareMaterialEvidence(expected, actual);
  assert.equal(result.passed, false);
  assert.equal(result.propagation.missing.length, 1);
  assert.equal(result.propagation.extra.length, 1);
  assert.equal(compareMaterialEvidence(expected, { ...expected, propagation: [] }).passed, false);
});
