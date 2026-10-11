/**
 * W5 — Repair Planner Tests
 *
 * Proves the RepairPlanner correctly generates multi-step plans with
 * dependency resolution, code patches, budget allocation, and exhaustion handling.
 */
import * as assert from 'assert';
import { RepairPlanner } from '../src/core/repair_planner';
import { LocatedError } from '../src/core/error_locator';

async function runTests() {
  console.log('=== W5 — Repair Planner Tests ===\n');

  const planner = new RepairPlanner();

  // Test 1: Single-file error → plan with 1 code-patch + 1 verify
  {
    console.log('Test 1: Single-file error plan');
    const errors: LocatedError[] = [
      {
        filePath: 'src/index.ts',
        line: 42,
        errorType: 'type',
        rawMessage: 'TS2345: Argument of type string is not assignable'
      }
    ];

    const plan = planner.plan('some stderr', 'None', errors);

    assert.strictEqual(plan.steps.length, 2, `Should have 2 steps, got ${plan.steps.length}`);
    assert.strictEqual(plan.steps[0].kind, 'code-patch', 'First step should be code-patch');
    assert.strictEqual(plan.steps[0].targetFile, 'src/index.ts', 'Target should be src/index.ts');
    assert.strictEqual(plan.steps[0].status, 'pending', 'Status should be pending');
    assert.strictEqual(plan.steps[1].kind, 'verify', 'Last step should be verify');

    console.log('  ✓ Single file: 1 code-patch + 1 verify');
    console.log('[PASS] Test 1: Single-file error plan.\n');
  }

  // Test 2: Multi-file error → plan with N code-patch steps + 1 verify
  {
    console.log('Test 2: Multi-file error plan');
    const errors: LocatedError[] = [
      {
        filePath: 'src/cli/index.ts',
        line: 14,
        errorType: 'type',
        rawMessage: 'TS2345: Type error in cli'
      },
      {
        filePath: 'src/core/sandbox/index.ts',
        line: 42,
        errorType: 'type',
        rawMessage: 'TS2345: Type error in sandbox'
      }
    ];

    const plan = planner.plan('some stderr', 'None', errors);

    assert.strictEqual(plan.steps.length, 3, `Should have 3 steps, got ${plan.steps.length}`);
    assert.strictEqual(plan.steps[0].kind, 'code-patch', 'Step 1 = code-patch');
    assert.strictEqual(plan.steps[0].targetFile, 'src/cli/index.ts', 'Step 1 target');
    assert.strictEqual(plan.steps[1].kind, 'code-patch', 'Step 2 = code-patch');
    assert.strictEqual(plan.steps[1].targetFile, 'src/core/sandbox/index.ts', 'Step 2 target');
    assert.strictEqual(plan.steps[2].kind, 'verify', 'Last step = verify');

    console.log('  ✓ Multi file: 2 code-patches + 1 verify');
    console.log('[PASS] Test 2: Multi-file error plan.\n');
  }

  // Test 3: Dependency conflict + code error → dependency-resolution first
  {
    console.log('Test 3: Dependency conflict + code error');
    const errors: LocatedError[] = [
      {
        filePath: 'src/index.ts',
        line: 10,
        errorType: 'syntax',
        rawMessage: 'SyntaxError: Unexpected token'
      }
    ];

    const plan = planner.plan('some stderr', 'lodash@4.17.21 conflicts with lodash@3.10.0', errors);

    assert.strictEqual(plan.steps.length, 3, `Should have 3 steps, got ${plan.steps.length}`);
    assert.strictEqual(plan.steps[0].kind, 'dependency-resolution', 'First step = dependency-resolution');
    assert.strictEqual(plan.steps[1].kind, 'code-patch', 'Second step = code-patch');
    assert.strictEqual(plan.steps[2].kind, 'verify', 'Last step = verify');

    console.log('  ✓ Dependency resolution comes before code patches');
    console.log('[PASS] Test 3: Dependency conflict + code error.\n');
  }

  // Test 4: Budget exhaustion — 3 files with maxAttempts=8, default 4/step
  // File 1 gets 4, file 2 gets 4, file 3 gets 0 (exhausted)
  {
    console.log('Test 4: Budget exhaustion with 3 files');
    const errors: LocatedError[] = [
      { filePath: 'a.ts', errorType: 'type', rawMessage: 'Error in a' },
      { filePath: 'b.ts', errorType: 'type', rawMessage: 'Error in b' },
      { filePath: 'c.ts', errorType: 'type', rawMessage: 'Error in c' }
    ];

    const plan = planner.plan('stderr', 'None', errors, 8, 4);

    // 3 code-patch steps + 1 verify = 4 total
    const patchSteps = plan.steps.filter(s => s.kind === 'code-patch');
    assert.strictEqual(patchSteps.length, 3, `Should have 3 code-patch steps, got ${patchSteps.length}`);

    // First two get budget 4 each
    assert.strictEqual(patchSteps[0].budgetUsed, 4, 'Step 1 budget = 4');
    assert.strictEqual(patchSteps[0].status, 'pending', 'Step 1 status = pending');

    assert.strictEqual(patchSteps[1].budgetUsed, 4, 'Step 2 budget = 4');
    assert.strictEqual(patchSteps[1].status, 'pending', 'Step 2 status = pending');

    // Third gets 0 budget and is marked failed
    assert.strictEqual(patchSteps[2].budgetUsed, 0, 'Step 3 budget = 0 (exhausted)');
    assert.strictEqual(patchSteps[2].status, 'failed', 'Step 3 status = failed');
    assert.ok(
      patchSteps[2].rationale.includes('budget exhausted'),
      `Step 3 rationale should mention budget exhaustion, got: "${patchSteps[2].rationale}"`
    );

    console.log('  ✓ File 1: budget=4 (pending)');
    console.log('  ✓ File 2: budget=4 (pending)');
    console.log('  ✓ File 3: budget=0 (failed, budget exhausted note)');
    console.log('[PASS] Test 4: Budget exhaustion.\n');
  }

  // Test 5: Missing dependency errors are excluded from code-patch steps
  {
    console.log('Test 5: Missing dependency excluded from patches');
    const errors: LocatedError[] = [
      {
        filePath: 'lodash',
        errorType: 'module-not-found',
        missingDependency: true,
        rawMessage: "Cannot find module 'lodash'"
      },
      {
        filePath: 'src/index.ts',
        errorType: 'type',
        rawMessage: 'TS2345: Type error'
      }
    ];

    const plan = planner.plan('stderr', 'None', errors);

    const patchSteps = plan.steps.filter(s => s.kind === 'code-patch');
    assert.strictEqual(patchSteps.length, 1, `Should have 1 code-patch (not 2), got ${patchSteps.length}`);
    assert.strictEqual(patchSteps[0].targetFile, 'src/index.ts', 'Should patch src/index.ts, not lodash');

    console.log('  ✓ Missing dependency filtered out, only code error patched');
    console.log('[PASS] Test 5: Missing dependency excluded.\n');
  }

  // Test 6: Duplicate file errors are deduplicated
  {
    console.log('Test 6: Duplicate file deduplication');
    const errors: LocatedError[] = [
      { filePath: 'src/index.ts', line: 10, errorType: 'type', rawMessage: 'Error 1' },
      { filePath: 'src/index.ts', line: 20, errorType: 'type', rawMessage: 'Error 2' },
      { filePath: 'src/utils.ts', line: 5, errorType: 'syntax', rawMessage: 'Error 3' }
    ];

    const plan = planner.plan('stderr', 'None', errors);
    const patchSteps = plan.steps.filter(s => s.kind === 'code-patch');
    assert.strictEqual(patchSteps.length, 2, `Should have 2 code-patches (deduplicated), got ${patchSteps.length}`);

    console.log('  ✓ Two errors in same file deduplicated to 1 code-patch step');
    console.log('[PASS] Test 6: Duplicate file deduplication.\n');
  }

  // Test 7: Empty errors list → just a verify step
  {
    console.log('Test 7: Empty errors list');
    const plan = planner.plan('stderr', 'None', []);

    assert.strictEqual(plan.steps.length, 1, `Should have 1 step (verify only), got ${plan.steps.length}`);
    assert.strictEqual(plan.steps[0].kind, 'verify', 'Only step should be verify');

    console.log('  ✓ Empty errors → verify only');
    console.log('[PASS] Test 7: Empty errors list.\n');
  }

  console.log('=== ALL W5 REPAIR PLANNER TESTS PASSED ===');
}

runTests().catch((err) => {
  console.error(`\n[FAIL] ${err.message}`);
  process.exit(1);
});
