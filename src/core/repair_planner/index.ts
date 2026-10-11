// src/core/repair_planner/index.ts
//
// W5 — Repair Planner
//
// Orchestrates multi-step repair strategies. Given located errors and conflict
// data, produces an ordered plan of steps (dependency resolution, code patches,
// verification) with per-step iteration budgets drawn from a shared global cap.

import { LocatedError } from '../error_locator';

export interface RepairStep {
  kind: 'dependency-resolution' | 'code-patch' | 'file-creation' | 'verify';
  targetFile?: string;
  rationale: string;
  status: 'pending' | 'in-progress' | 'done' | 'failed';
  budgetUsed?: number;   // iterations actually consumed by this step
}

export interface RepairPlan {
  steps: RepairStep[];
}

export class RepairPlanner {
  /**
   * Generates a repair plan from build errors and conflict data.
   *
   * Sub-budget rule: each code-patch step gets a default sub-budget of
   * `defaultStepBudget` iterations, drawn from the shared global `maxAttempts`.
   * Steps are attempted in order; if a step's budget would push the running
   * total past `maxAttempts`, that step gets whatever budget remains (down to 0).
   * A step given 0 budget is marked `status: 'failed'` with the exhaustion note.
   *
   * @param initialStderr - Raw stderr from the failed build
   * @param conflictSummary - Dependency conflict data ('None' if no conflicts)
   * @param locatedErrors - Errors located by ErrorLocator (already filtered for missingDependency)
   * @param maxAttempts - Global iteration budget (default 8)
   * @param defaultStepBudget - Per-step iteration budget (default 4)
   * @returns A RepairPlan with ordered steps
   */
  plan(
    initialStderr: string,
    conflictSummary: string,
    locatedErrors: LocatedError[],
    maxAttempts: number = 8,
    defaultStepBudget: number = 4
  ): RepairPlan {
    const steps: RepairStep[] = [];
    let budgetRemaining = maxAttempts;

    // Step 1: If there's a dependency conflict, resolve it first
    if (conflictSummary !== 'None' && conflictSummary.trim().length > 0) {
      steps.push({
        kind: 'dependency-resolution',
        rationale: `Resolve dependency conflict: ${conflictSummary.substring(0, 100)}`,
        status: 'pending'
      });
      // Dependency resolution doesn't consume iteration budget (it's a different path)
    }

    // Step 2: For each unique file with errors (excluding missing dependencies),
    // create a code-patch step with a sub-budget
    const patchableErrors = locatedErrors.filter(e => !e.missingDependency);
    const uniqueFiles = this.deduplicateByFile(patchableErrors);

    for (const error of uniqueFiles) {
      const stepBudget = Math.min(defaultStepBudget, budgetRemaining);

      if (stepBudget <= 0) {
        steps.push({
          kind: 'code-patch',
          targetFile: error.filePath,
          rationale: `skipped — repair budget exhausted by prior steps`,
          status: 'failed',
          budgetUsed: 0
        });
      } else {
        steps.push({
          kind: 'code-patch',
          targetFile: error.filePath,
          rationale: `Fix ${error.errorType} error: ${error.rawMessage.substring(0, 100)}`,
          status: 'pending',
          budgetUsed: stepBudget  // allocated budget (actual usage tracked at runtime)
        });
        budgetRemaining -= stepBudget;
      }
    }

    // Step 3: Final verification step
    steps.push({
      kind: 'verify',
      rationale: 'Full build verification after all patches applied',
      status: 'pending'
    });

    return { steps };
  }

  /**
   * Deduplicates located errors by file path, keeping the first (highest priority)
   * error for each unique file.
   */
  private deduplicateByFile(errors: LocatedError[]): LocatedError[] {
    const seen = new Set<string>();
    const result: LocatedError[] = [];

    for (const error of errors) {
      if (!seen.has(error.filePath)) {
        seen.add(error.filePath);
        result.push(error);
      }
    }

    return result;
  }
}
