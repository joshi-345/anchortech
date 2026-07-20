// TODO: port to Rust for the security-critical path
// src/core/dag/resolver.ts
//
// ConflictResolver — Hardening Playbook v1.1
//
// Strategy: When the DAG detects transitive version conflicts that would cause
// `npm install` to fail, inject npm `overrides` into package.json to force a
// single resolvable version. This unblocks the AI repair loop from fighting
// unsolvable install errors, letting it focus on source code compatibility.
//
// Limitation (documented): Forces the highest detected version. This works for
// most semver-compatible cases but will fail if a package hard-requires a lower
// major version (e.g., gulp@3 requires lodash@3 specifically). True semver
// intersection (PubGrub) is the v2 upgrade path.

import { DependencyConflict } from './index';

export interface ResolutionResult {
  applied: boolean;
  overridesApplied: Record<string, string>;
  summary: string;
}

export class ConflictResolver {
  /**
   * Resolves dependency conflicts by forcing a single version per package using
   * npm's `overrides` field. Picks the highest detected version among all clashes.
   *
   * @param conflicts - Array of DependencyConflict objects from DependencyDAG
   * @returns ResolutionResult with the overrides map and a human-readable summary
   */
  resolve(conflicts: DependencyConflict[]): ResolutionResult {
    const overrides: Record<string, string> = {};

    for (const conflict of conflicts) {
      // Collect all versions involved in this conflict
      const versions = conflict.clashes.map(c => c.version).filter(Boolean);

      if (versions.length === 0) continue;

      // Sort descending by version string with numeric awareness.
      // This correctly ranks 4.17.21 > 3.10.1 > 2.0.0 without a full semver lib.
      // v2: replace with proper semver.maxSatisfying() using the semver package.
      const sorted = [...versions].sort((a, b) =>
        b.localeCompare(a, undefined, { numeric: true, sensitivity: 'base' })
      );
      const forcedVersion = sorted[0];

      overrides[conflict.packageName] = forcedVersion;
    }

    if (Object.keys(overrides).length === 0) {
      return {
        applied: false,
        overridesApplied: {},
        summary: 'No resolvable conflicts found. ConflictResolver made no changes.'
      };
    }

    const overrideList = Object.entries(overrides)
      .map(([pkg, ver]) => `${pkg}@${ver}`)
      .join(', ');

    const summary =
      `ConflictResolver applied npm overrides: forced ${overrideList}. ` +
      `npm install should now succeed. The AI must ensure source code is ` +
      `compatible with these forced versions and must not pin older API usage.`;

    return {
      applied: true,
      overridesApplied: overrides,
      summary
    };
  }
}
