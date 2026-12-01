import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
const identity = value => typeof value === 'string' ? value.split(':').at(-1) : value;
const unique = values => [...new Set(values)].sort();
const factKey = row => JSON.stringify([row.event, row.product, row.batch, row.relation]);

// Independent fixture oracle: reachability establishes material exposure, not causal defects.
export function buildQualityOracle(source, supplierId) {
  if (!Array.isArray(source.instances) || !supplierId) throw new Error('A fixture snapshot and supplier ID are required.');
  const records = type => source.instances.filter(i => i.classPath?.split('/').at(-1) === type).map(i => i.attributes);
  const roots = unique(records('batch').filter(b => identity(b.supplier_id) === supplierId).map(b => b.batch_no));
  const processes = records('process_execution');
  const visited = new Set(roots), frontiers = [];
  let frontier = roots;
  while (frontier.length) {
    frontiers.push(frontier.length);
    const added = new Set();
    for (const p of processes) {
      if (![1, 2].some(slot => visited.has(identity(p[`consumes_batch_no_${slot}`])))) continue;
      const output = identity(p.produces_batch_no);
      if (output && !visited.has(output)) added.add(output);
    }
    frontier = [...added];
    for (const batch of frontier) visited.add(batch);
  }
  const propagation = [];
  for (const p of processes) for (const slot of [1, 2]) {
    const batch = identity(p[`consumes_batch_no_${slot}`]), output = identity(p.produces_batch_no);
    if (visited.has(batch) && output) propagation.push({ event: p.execution_id, product: output, batch, relation: `consumes_${slot}` });
  }
  const terminals = [], removalProducts = [];
  for (const a of records('assembly_event')) for (const slot of [1, 2, 3, 4]) {
    const batch = identity(a[`uses_batch_no_${slot}`]), product = identity(a.product_sn);
    if (visited.has(batch) && product) terminals.push({ event: a.assembly_id, product, batch, relation: slot === 1 ? 'uses_batch' : `uses_batch_${slot}` });
  }
  for (const r of records('part_replacement_event')) {
    const batch = identity(r.installs_batch_no), product = identity(r.product_sn);
    if (visited.has(batch) && product) terminals.push({ event: r.replacement_id, product, batch, relation: 'part_replacement_install' });
    if (visited.has(identity(r.removes_batch_no)) && product) removalProducts.push(product);
  }
  return { roots, batches: [...visited].sort(), frontiers, propagation, terminals,
    products: unique(terminals.map(t => t.product)), removalProducts: unique(removalProducts) };
}
function compare(expected, actual, key = value => value) {
  const want = new Set(expected.map(key)), got = new Set(actual.map(key));
  return { expected: want.size, actual: got.size, duplicates: actual.length - got.size,
    missing: [...want].filter(v => !got.has(v)), extra: [...got].filter(v => !want.has(v)) };
}
export function compareMaterialEvidence(expected, actual) {
  const result = { batches: compare(expected.batches, actual.batches), products: compare(expected.products, actual.products),
    propagation: compare(expected.propagation, actual.propagation ?? [], factKey),
    terminals: compare(expected.terminals, actual.terminals, factKey) };
  return { passed: Object.values(result).every(r => !r.missing.length && !r.extra.length && !r.duplicates), ...result };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [fixture, supplierId, output, actual] = process.argv.slice(2);
  if (!fixture || !supplierId || !output) throw new Error('Usage: node scripts/quality-report-oracle.mjs fixture.json supplier-id output.json [material-evidence.json]');
  const expected = buildQualityOracle(JSON.parse(readFileSync(fixture, 'utf8')), supplierId);
  const audit = actual ? compareMaterialEvidence(expected, JSON.parse(readFileSync(actual, 'utf8'))) : undefined;
  writeFileSync(output, JSON.stringify({ expected, audit }, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ roots: expected.roots.length, batches: expected.batches.length, products: expected.products.length,
    terminals: expected.terminals.length, propagation: expected.propagation.length, frontiers: expected.frontiers, passed: audit?.passed }));
  if (audit && !audit.passed) process.exitCode = 1;
}
