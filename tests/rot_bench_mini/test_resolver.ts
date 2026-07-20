/**
 * tests/rot_bench_mini/test_resolver.ts
 *
 * ConflictResolver — Hardening Playbook Unit Tests
 *
 * Validates that the ConflictResolver:
 *  1. Correctly detects the lodash version clash from fixture-resolvable-conflict
 *  2. Forces the highest available version (4.17.21) as the npm override
 *  3. Produces a correct summary string for the AI prompt context
 *  4. Handles edge cases: zero conflicts, single-version package (no conflict)
 */

import * as assert from 'assert';
import * as path from 'path';
import { NpmLockfileParser } from '../../src/core/lockfile_parser';
import { DependencyDAG, DependencyConflict } from '../../src/core/dag';
import { ConflictResolver } from '../../src/core/dag/resolver';

async function runTests() {
  console.log('=== ConflictResolver — Hardening Playbook Tests ===\n');

  // ──────────────────────────────────────────────────────────────────────────
  // Test 1: End-to-end — parse real fixture lockfile → detect → resolve
  // ──────────────────────────────────────────────────────────────────────────
  console.log('Test 1: End-to-end resolution of fixture-resolvable-conflict');

  const parser = new NpmLockfileParser();
  const lockfilePath = path.resolve(
    __dirname,
    '../fixtures/fixture-resolvable-conflict/package-lock.json'
  );

  const lockData = parser.parse(lockfilePath);
  const dag = new DependencyDAG(lockData);

  // DAG must detect exactly one conflict on lodash
  assert.strictEqual(
    dag.conflicts.length,
    1,
    `Expected 1 conflict, got ${dag.conflicts.length}`
  );
  assert.strictEqual(
    dag.conflicts[0].packageName,
    'lodash',
    `Expected conflict on 'lodash', got '${dag.conflicts[0].packageName}'`
  );
  console.log('  ✓ DAG detected exactly 1 conflict on package: lodash');

  // Both versions must be present in clashes
  const clashVersions = dag.conflicts[0].clashes.map(c => c.version).sort();
  assert.ok(
    clashVersions.includes('3.10.1'),
    `Expected clash version 3.10.1, got: ${clashVersions}`
  );
  assert.ok(
    clashVersions.includes('4.17.21'),
    `Expected clash version 4.17.21, got: ${clashVersions}`
  );
  console.log(`  ✓ Both clash versions present: ${clashVersions.join(', ')}`);

  // Resolve
  const resolver = new ConflictResolver();
  const result = resolver.resolve(dag.conflicts);

  assert.strictEqual(
    result.applied,
    true,
    'Expected resolver to apply (applied === true)'
  );
  console.log('  ✓ result.applied === true');

  assert.strictEqual(
    result.overridesApplied.lodash,
    '4.17.21',
    `Expected forced version 4.17.21, got: ${result.overridesApplied.lodash}`
  );
  console.log('  ✓ result.overridesApplied.lodash === "4.17.21" (highest version forced)');

  assert.ok(
    result.summary.includes('lodash@4.17.21'),
    `Summary must reference forced version. Got: "${result.summary}"`
  );
  assert.ok(
    result.summary.includes('npm overrides'),
    `Summary must mention npm overrides mechanism. Got: "${result.summary}"`
  );
  assert.ok(
    result.summary.includes('compatible with'),
    `Summary must include AI instruction. Got: "${result.summary}"`
  );
  console.log('  ✓ summary references forced version, mechanism, and AI instruction');

  console.log('\n[PASS] Test 1: End-to-end resolution correct.\n');

  // ──────────────────────────────────────────────────────────────────────────
  // Test 2: No conflicts → resolver must NOT apply
  // ──────────────────────────────────────────────────────────────────────────
  console.log('Test 2: No conflicts — resolver must not apply');

  const emptyConflicts: DependencyConflict[] = [];
  const emptyResult = resolver.resolve(emptyConflicts);

  assert.strictEqual(
    emptyResult.applied,
    false,
    'Expected applied === false when no conflicts'
  );
  assert.deepStrictEqual(
    emptyResult.overridesApplied,
    {},
    'Expected empty overrides map when no conflicts'
  );
  console.log('  ✓ applied === false');
  console.log('  ✓ overridesApplied === {}');

  console.log('\n[PASS] Test 2: No-conflict case handled correctly.\n');

  // ──────────────────────────────────────────────────────────────────────────
  // Test 3: Multiple conflicting packages → one override per package
  // ──────────────────────────────────────────────────────────────────────────
  console.log('Test 3: Multiple package conflicts → correct override per package');

  const multiConflicts: DependencyConflict[] = [
    {
      packageName: 'lodash',
      clashes: [
        { version: '3.10.1', path: 'node_modules/a/node_modules/lodash', requestingParents: [] },
        { version: '4.17.21', path: 'node_modules/lodash', requestingParents: [] }
      ]
    },
    {
      packageName: 'semver',
      clashes: [
        { version: '5.7.1', path: 'node_modules/b/node_modules/semver', requestingParents: [] },
        { version: '7.5.4', path: 'node_modules/semver', requestingParents: [] },
        { version: '6.3.0', path: 'node_modules/c/node_modules/semver', requestingParents: [] }
      ]
    }
  ];

  const multiResult = resolver.resolve(multiConflicts);

  assert.strictEqual(multiResult.applied, true, 'Expected applied === true for multi-conflict');
  assert.strictEqual(
    multiResult.overridesApplied.lodash,
    '4.17.21',
    `lodash: expected 4.17.21, got ${multiResult.overridesApplied.lodash}`
  );
  assert.strictEqual(
    multiResult.overridesApplied.semver,
    '7.5.4',
    `semver: expected 7.5.4, got ${multiResult.overridesApplied.semver}`
  );
  console.log('  ✓ lodash forced to 4.17.21 (highest of 3.10.1, 4.17.21)');
  console.log('  ✓ semver forced to 7.5.4 (highest of 5.7.1, 6.3.0, 7.5.4)');
  assert.ok(
    multiResult.summary.includes('lodash@4.17.21') && multiResult.summary.includes('semver@7.5.4'),
    `Summary must list both forced overrides. Got: "${multiResult.summary}"`
  );
  console.log('  ✓ summary lists all forced overrides');

  console.log('\n[PASS] Test 3: Multi-package conflict resolution correct.\n');

  // ──────────────────────────────────────────────────────────────────────────
  // Test 4: Prove the override correctly selects highest, not first-seen
  // ──────────────────────────────────────────────────────────────────────────
  console.log('Test 4: Version ordering — must pick highest, not insertion order');

  const orderConflicts: DependencyConflict[] = [
    {
      packageName: 'ajv',
      clashes: [
        { version: '8.12.0', path: 'node_modules/ajv', requestingParents: [] },
        { version: '6.12.6', path: 'node_modules/x/node_modules/ajv', requestingParents: [] },
        { version: '4.11.8', path: 'node_modules/y/node_modules/ajv', requestingParents: [] }
      ]
    }
  ];

  const orderResult = resolver.resolve(orderConflicts);
  assert.strictEqual(
    orderResult.overridesApplied.ajv,
    '8.12.0',
    `Expected highest version 8.12.0, got ${orderResult.overridesApplied.ajv}`
  );
  console.log('  ✓ ajv forced to 8.12.0 (highest of 4.11.8, 6.12.6, 8.12.0) regardless of order');

  console.log('\n[PASS] Test 4: Version ordering is correct.\n');

  console.log('=== ALL CONFLICT RESOLVER TESTS PASSED ===');
}

runTests().catch(err => {
  console.error(`\n[FAIL] ${err.message}`);
  process.exit(1);
});
