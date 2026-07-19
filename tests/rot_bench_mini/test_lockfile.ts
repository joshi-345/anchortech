import * as path from 'path';
import { NpmLockfileParser } from '../../src/core/lockfile_parser';
import { DependencyDAG } from '../../src/core/dag';

function runTest() {
  const lockfilePath = path.resolve(__dirname, '../fixtures/fixture-conflict/package-lock.json');
  console.log(`Testing lockfile parsing and DAG generation on: ${lockfilePath}`);

  const parser = new NpmLockfileParser();
  const parsedData = parser.parse(lockfilePath);

  console.log(`Parsed project: ${parsedData.name} v${parsedData.version}`);
  console.log(`Found ${Object.keys(parsedData.packages).length} packages in lockfile.`);

  const dag = new DependencyDAG(parsedData);

  console.log(`Total DAG nodes: ${dag.nodes.size}`);
  console.log(`Detected conflicts count: ${dag.conflicts.length}`);

  // Assertions
  if (dag.conflicts.length !== 1) {
    throw new Error(`Expected exactly 1 conflict, found ${dag.conflicts.length}`);
  }

  const lodashConflict = dag.conflicts[0];
  if (lodashConflict.packageName !== 'lodash') {
    throw new Error(`Expected conflict package to be 'lodash', got '${lodashConflict.packageName}'`);
  }

  console.log(`\nConflict details for: ${lodashConflict.packageName}`);
  for (const clash of lodashConflict.clashes) {
    console.log(` - Version: ${clash.version} at path: ${clash.path}`);
    for (const parent of clash.requestingParents) {
      console.log(`   - Requested by: ${parent.parentName}@${parent.parentVersion} with range: ${parent.requestedRange}`);
    }
  }

  // Verify versions
  const versions = lodashConflict.clashes.map(c => c.version).sort();
  if (versions[0] !== '3.10.1' || versions[1] !== '4.17.21') {
    throw new Error(`Expected conflicting versions '3.10.1' and '4.17.21', got [${versions.join(', ')}]`);
  }

  // Verify parents
  const clash3 = lodashConflict.clashes.find(c => c.version === '3.10.1')!;
  const parentOf3 = clash3.requestingParents[0];
  if (parentOf3.parentName !== 'dep-a' || parentOf3.requestedRange !== '^3.0.0') {
    throw new Error(`Expected parent of 3.10.1 to be dep-a with range ^3.0.0, got ${parentOf3.parentName} requesting ${parentOf3.requestedRange}`);
  }

  const clash4 = lodashConflict.clashes.find(c => c.version === '4.17.21')!;
  const parentOf4 = clash4.requestingParents[0];
  if (parentOf4.parentName !== 'dep-b' || parentOf4.requestedRange !== '^4.0.0') {
    throw new Error(`Expected parent of 4.17.21 to be dep-b with range ^4.0.0, got ${parentOf4.parentName} requesting ${parentOf4.requestedRange}`);
  }

  console.log('\n[PASS] Lockfile & DAG conflict detection tests passed successfully!');
}

try {
  runTest();
  process.exit(0);
} catch (error: any) {
  console.error('[FAIL] Test failed:', error.message);
  process.exit(1);
}
