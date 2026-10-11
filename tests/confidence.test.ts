/**
 * W4 — Confidence Scoring Tests
 *
 * Proves the confidence scoring formula correctly differentiates between
 * high-quality minimal fixes and low-quality broad rewrites.
 */
import * as assert from 'assert';
import { computeConfidence, classifyDiffScope, formatConfidence, ConfidenceScore } from '../src/core/confidence';

async function runTests() {
  console.log('=== W4 — Confidence Scoring Tests ===\n');

  // Test 1: Minimal one-line fix with passing tests scores > 0.7
  {
    console.log('Test 1: High confidence — minimal fix, tests pass');
    const score = computeConfidence({
      buildPassed: true,
      diffScope: 'minimal',
      testsPassed: true,
      modelSelfReportedCertainty: 0.9
    });

    assert.ok(score > 0.7, `Score should be > 0.7, got ${score}`);
    // Expected: 0.30 + 0.30 + 0.25 + 0.15*0.9 = 0.985
    console.log(`  ✓ Score = ${score.toFixed(3)} (> 0.7)`);
    console.log('[PASS] Test 1: High confidence score.\n');
  }

  // Test 2: Broad rewrite that makes build pass but tests fail scores < 0.4
  {
    console.log('Test 2: Low confidence — broad rewrite, tests fail');
    const score = computeConfidence({
      buildPassed: true,
      diffScope: 'broad',
      testsPassed: false,
      modelSelfReportedCertainty: 0.3
    });

    assert.ok(score < 0.4, `Score should be < 0.4, got ${score}`);
    // Expected: 0.30 + 0.00 + (-0.10) + 0.15*0.3 = 0.245
    console.log(`  ✓ Score = ${score.toFixed(3)} (< 0.4)`);
    console.log('[PASS] Test 2: Low confidence score.\n');
  }

  // Test 3: Missing test suite gives neutral score (not penalty)
  {
    console.log('Test 3: Neutral score when tests are unavailable');
    const withTests = computeConfidence({
      buildPassed: true,
      diffScope: 'minimal',
      testsPassed: undefined,  // no test suite
      modelSelfReportedCertainty: 0.8
    });

    const withFailingTests = computeConfidence({
      buildPassed: true,
      diffScope: 'minimal',
      testsPassed: false,
      modelSelfReportedCertainty: 0.8
    });

    assert.ok(withTests > withFailingTests, 
      `Undefined tests (${withTests}) should score higher than failing tests (${withFailingTests})`);
    console.log(`  ✓ No tests (${withTests.toFixed(3)}) > failing tests (${withFailingTests.toFixed(3)})`);
    console.log('[PASS] Test 3: Neutral test score.\n');
  }

  // Test 4: Build failed scores low
  {
    console.log('Test 4: Build failed gives low score');
    const score = computeConfidence({
      buildPassed: false,
      diffScope: 'minimal',
      testsPassed: undefined,
    });

    assert.ok(score < 0.5, `Score should be < 0.5 when build fails, got ${score}`);
    // Expected: 0.00 + 0.30 + 0.00 = 0.30
    console.log(`  ✓ Score = ${score.toFixed(3)} (< 0.5)`);
    console.log('[PASS] Test 4: Failed build low score.\n');
  }

  // Test 5: classifyDiffScope thresholds
  {
    console.log('Test 5: Diff scope classification');
    assert.strictEqual(classifyDiffScope(0, 10), 'minimal', '0/10 = minimal');
    assert.strictEqual(classifyDiffScope(1, 10), 'minimal', '1/10 = minimal');
    assert.strictEqual(classifyDiffScope(2, 10), 'moderate', '2/10 = moderate');
    assert.strictEqual(classifyDiffScope(3, 10), 'moderate', '3/10 = moderate');
    assert.strictEqual(classifyDiffScope(4, 10), 'broad', '4/10 = broad');
    assert.strictEqual(classifyDiffScope(0, 0), 'minimal', '0/0 = minimal');
    assert.strictEqual(classifyDiffScope(1, 0), 'moderate', '1/0 = moderate (no declarations)');
    console.log('  ✓ All diff scope thresholds correct');
    console.log('[PASS] Test 5: Diff scope classification.\n');
  }

  // Test 6: Score clamping
  {
    console.log('Test 6: Score clamping to [0, 1]');
    const maxScore = computeConfidence({
      buildPassed: true,
      diffScope: 'minimal',
      testsPassed: true,
      modelSelfReportedCertainty: 1.0
    });
    assert.ok(maxScore <= 1.0, `Max score should be <= 1.0, got ${maxScore}`);
    assert.ok(maxScore >= 0.0, `Max score should be >= 0.0, got ${maxScore}`);

    const minScore = computeConfidence({
      buildPassed: false,
      diffScope: 'broad',
      testsPassed: false,
      modelSelfReportedCertainty: 0.0
    });
    assert.ok(minScore >= 0.0, `Min score should be >= 0.0, got ${minScore}`);
    console.log(`  ✓ Max score = ${maxScore.toFixed(3)}, Min score = ${minScore.toFixed(3)}, both in [0, 1]`);
    console.log('[PASS] Test 6: Score clamping.\n');
  }

  // Test 7: formatConfidence produces readable output
  {
    console.log('Test 7: Format confidence output');
    const score: ConfidenceScore = {
      value: 0.85,
      factors: {
        buildPassed: true,
        diffScope: 'minimal',
        testsPassed: true,
        modelSelfReportedCertainty: 0.9
      }
    };
    const formatted = formatConfidence(score);
    assert.ok(formatted.includes('0.85'), `Should include value, got: ${formatted}`);
    assert.ok(formatted.includes('build'), `Should include build status, got: ${formatted}`);
    assert.ok(formatted.includes('minimal'), `Should include diff scope, got: ${formatted}`);
    console.log(`  ✓ Formatted: "${formatted}"`);
    console.log('[PASS] Test 7: Format confidence.\n');
  }

  console.log('=== ALL W4 CONFIDENCE SCORING TESTS PASSED ===');
}

runTests().catch((err) => {
  console.error(`\n[FAIL] ${err.message}`);
  process.exit(1);
});
