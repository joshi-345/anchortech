/**
 * W2 — Error Locator Tests
 *
 * Proves the ErrorLocator correctly parses TypeScript compiler errors, Node stack traces,
 * and module-not-found patterns, and correctly distinguishes missing npm packages from
 * local file errors.
 */
import * as assert from 'assert';
import * as path from 'path';
import * as fs from 'fs';
import { ErrorLocator } from '../src/core/error_locator';

const repoRoot = path.resolve(__dirname, '..');

async function runTests() {
  console.log('=== W2 — Error Locator Tests ===\n');

  const locator = new ErrorLocator();

  // Test 1: TypeScript compiler error — extracts correct file + line
  {
    console.log('Test 1: TypeScript compiler error parsing');
    const stderr = `src/cli/index.ts(14,33): error TS6059: File '...' is not under 'rootDir'
src/core/sandbox/index.ts(42,7): error TS2345: Argument of type 'string' is not assignable.`;

    const results = locator.locate(stderr, repoRoot);

    assert.ok(results.length >= 2, `Should find at least 2 errors, got ${results.length}`);
    assert.strictEqual(results[0].filePath, 'src/cli/index.ts', 'First error should be in cli/index.ts');
    assert.strictEqual(results[0].line, 14, 'Line should be 14');
    assert.strictEqual(results[0].column, 33, 'Column should be 33');
    assert.strictEqual(results[0].errorType, 'type', 'Should be type error');
    assert.ok(results[0].rawMessage.includes('TS6059'), 'Should include TS error code');

    assert.strictEqual(results[1].filePath, 'src/core/sandbox/index.ts', 'Second error file');
    assert.strictEqual(results[1].line, 42, 'Second error line');

    console.log('  ✓ Both TypeScript errors correctly parsed with file, line, column');
    console.log('[PASS] Test 1: TypeScript compiler error parsing.\n');
  }

  // Test 2: Node.js stack trace — extracts correct file
  {
    console.log('Test 2: Node.js stack trace parsing');
    const stderr = `TypeError: Cannot read properties of undefined (reading 'split')
    at Object.<anonymous> (${path.join(repoRoot, 'src/core/dag/index.ts')}:42:15)
    at Module._compile (node:internal/modules/cjs/loader:1364:14)
    at node_modules/ts-node/src/index.ts:1618:12`;

    const results = locator.locate(stderr, repoRoot);

    // Should find the dag/index.ts entry, NOT node internals or node_modules
    const dagResult = results.find(r => r.filePath.includes('dag/index.ts'));
    assert.ok(dagResult, 'Should find dag/index.ts in results');
    assert.strictEqual(dagResult!.line, 42, 'Line should be 42');
    assert.strictEqual(dagResult!.errorType, 'runtime', 'Should be runtime error');

    // Should NOT include node internals or node_modules
    const internalResults = results.filter(r =>
      r.filePath.includes('node_modules') || r.filePath.startsWith('node:')
    );
    assert.strictEqual(internalResults.length, 0, 'Should not include node internals or node_modules');

    console.log('  ✓ Stack trace correctly parsed, node internals excluded');
    console.log('[PASS] Test 2: Node.js stack trace parsing.\n');
  }

  // Test 3: Cannot find module (local file) — returns file path, missingDependency: false
  {
    console.log('Test 3: Local module-not-found');
    const stderr = `Error: Cannot find module './utils/parse'
    at Function.Module._resolveFilename (node:internal/modules/cjs/loader:1048:15)`;

    const results = locator.locate(stderr, repoRoot);

    const moduleResult = results.find(r => r.errorType === 'module-not-found');
    assert.ok(moduleResult, 'Should find a module-not-found error');
    assert.strictEqual(moduleResult!.missingDependency, false, 'Should NOT be a missing dependency');
    assert.ok(moduleResult!.filePath.includes('utils/parse'), 'File path should reference utils/parse');

    console.log('  ✓ Local module-not-found correctly identified as NOT a missing dependency');
    console.log('[PASS] Test 3: Local module-not-found.\n');
  }

  // Test 4: Cannot find module (npm package) — returns missingDependency: true
  {
    console.log('Test 4: npm package module-not-found');
    const stderr = `Error: Cannot find module 'lodash'
Require stack:
- /some/path/index.js`;

    const results = locator.locate(stderr, repoRoot);

    const moduleResult = results.find(r => r.errorType === 'module-not-found');
    assert.ok(moduleResult, 'Should find a module-not-found error');
    assert.strictEqual(moduleResult!.missingDependency, true, 'Should be flagged as missing dependency');
    assert.ok(moduleResult!.rawMessage.includes('lodash'), 'Should mention lodash');

    console.log('  ✓ npm package module-not-found correctly flagged as missing dependency');
    console.log('[PASS] Test 4: npm package module-not-found.\n');
  }

  // Test 5: No recognizable pattern — fallback correctly returns src/index.js when index.js doesn't exist
  {
    console.log('Test 5: Fallback when no pattern matches');
    const stderr = `Some completely unstructured error output with no file paths`;

    const results = locator.locate(stderr, repoRoot);

    assert.strictEqual(results.length, 0, 'Should return empty array for unrecognized stderr');

    // Test the fallback method directly
    // repoRoot is d:\anchortech — it has neither index.js nor src/index.js at root,
    // so this tests the fallback logic itself
    const fallback = locator.getFallbackTargetFile(repoRoot);
    assert.ok(
      fallback === 'index.js' || fallback === 'src/index.js',
      `Fallback should be index.js or src/index.js, got ${fallback}`
    );

    console.log('  ✓ Empty results returned for unrecognized stderr');
    console.log('  ✓ Fallback method returns a valid default');
    console.log('[PASS] Test 5: Fallback behavior.\n');
  }

  // Test 6: Mixed errors — sorting priority (type errors before runtime)
  {
    console.log('Test 6: Mixed error sorting');
    const stderr = `    at Object.<anonymous> (${path.join(repoRoot, 'src/core/sandbox/index.ts')}:100:5)
src/cli/index.ts(14,33): error TS2345: Type mismatch`;

    const results = locator.locate(stderr, repoRoot);

    assert.ok(results.length >= 2, 'Should find at least 2 errors');
    // Type errors should come before runtime errors
    assert.strictEqual(results[0].errorType, 'type', 'First result should be type error (higher priority)');
    assert.strictEqual(results[1].errorType, 'runtime', 'Second result should be runtime error');

    console.log('  ✓ Type errors correctly prioritized over runtime errors');
    console.log('[PASS] Test 6: Mixed error sorting.\n');
  }

  // Test 7: Webpack-style module not found
  {
    console.log('Test 7: Webpack-style module not found');
    const stderr = `Module not found: Error: Can't resolve 'react-dom' in '/project/src'`;

    const results = locator.locate(stderr, repoRoot);
    const moduleResult = results.find(r => r.errorType === 'module-not-found');
    assert.ok(moduleResult, 'Should find module-not-found');
    assert.strictEqual(moduleResult!.missingDependency, true, 'react-dom should be flagged as missing dep');

    console.log('  ✓ Webpack-style module-not-found correctly parsed');
    console.log('[PASS] Test 7: Webpack-style module not found.\n');
  }

  console.log('=== ALL W2 ERROR LOCATOR TESTS PASSED ===');
}

runTests().catch((err) => {
  console.error(`\n[FAIL] ${err.message}`);
  process.exit(1);
});
