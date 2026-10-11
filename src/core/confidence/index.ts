// src/core/confidence/index.ts
//
// W4 — Confidence Scoring
//
// Computes a 0-1 confidence score from multiple signals (build result, diff scope,
// test result, model self-report) to help users evaluate repair quality beyond
// just "build passed."

export interface ConfidenceScore {
  value: number;          // 0-1
  factors: {
    buildPassed: boolean;
    diffScope: 'minimal' | 'moderate' | 'broad';
    testsPassed?: boolean;
    modelSelfReportedCertainty?: number;  // 0-1 from model's JSON response
  };
}

/**
 * Computes a confidence score from individual factors.
 *
 * Scoring formula:
 * - buildPassed:                 +0.30
 * - diffScope minimal:           +0.30; moderate: +0.15; broad: +0.00
 * - testsPassed true:            +0.25; false: -0.10; undefined: +0.00
 * - modelSelfReportedCertainty:  +0.15 × value
 *
 * Result clamped to [0, 1].
 */
export function computeConfidence(factors: ConfidenceScore['factors']): number {
  let score = 0;

  // Build result
  if (factors.buildPassed) {
    score += 0.30;
  }

  // Diff scope
  switch (factors.diffScope) {
    case 'minimal':
      score += 0.30;
      break;
    case 'moderate':
      score += 0.15;
      break;
    case 'broad':
      // +0.0
      break;
  }

  // Test result
  if (factors.testsPassed === true) {
    score += 0.25;
  } else if (factors.testsPassed === false) {
    score -= 0.10;
  }
  // undefined = neutral, +0.0

  // Model self-reported certainty
  if (typeof factors.modelSelfReportedCertainty === 'number') {
    const clamped = Math.max(0, Math.min(1, factors.modelSelfReportedCertainty));
    score += 0.15 * clamped;
  }

  // Clamp to [0, 1]
  return Math.max(0, Math.min(1, score));
}

/**
 * Determines the diff scope based on the number of AST changes relative to
 * the total number of top-level declarations.
 *
 * - minimal:  ≤ 1 change, or changes / total ≤ 10%
 * - moderate: changes / total ≤ 30%
 * - broad:    changes / total > 30%
 */
export function classifyDiffScope(changesCount: number, totalDeclarations: number): 'minimal' | 'moderate' | 'broad' {
  if (totalDeclarations === 0) {
    // No declarations to compare against — treat any change as moderate
    return changesCount === 0 ? 'minimal' : 'moderate';
  }

  const ratio = changesCount / totalDeclarations;

  if (changesCount <= 1 || ratio <= 0.10) {
    return 'minimal';
  } else if (ratio <= 0.30) {
    return 'moderate';
  } else {
    return 'broad';
  }
}

/**
 * Formats a confidence score for TTY display.
 */
export function formatConfidence(score: ConfidenceScore): string {
  const factors: string[] = [];

  factors.push(score.factors.buildPassed ? 'build ✔' : 'build ✘');
  factors.push(`diff: ${score.factors.diffScope}`);

  if (score.factors.testsPassed === true) {
    factors.push('tests: passed');
  } else if (score.factors.testsPassed === false) {
    factors.push('tests: failed');
  } else {
    factors.push('tests: n/a');
  }

  if (typeof score.factors.modelSelfReportedCertainty === 'number') {
    factors.push(`model self-report: ${score.factors.modelSelfReportedCertainty.toFixed(2)}`);
  }

  return `${score.value.toFixed(2)} (${factors.join(', ')})`;
}
