// src/core/error_locator/index.ts
//
// W2 — Error Location Parser
//
// Parses build stderr/stdout to identify the actual source file(s) causing errors,
// replacing the hardcoded index.js / src/index.js fallback in cli/index.ts.

import * as fs from 'fs';
import * as path from 'path';

export interface LocatedError {
  filePath: string;       // relative to repo root
  line?: number;
  column?: number;
  errorType: 'syntax' | 'type' | 'module-not-found' | 'runtime' | 'unknown';
  missingDependency?: boolean;  // true when module-not-found target is an npm package, not a local file
  rawMessage: string;
}

export class ErrorLocator {
  /**
   * Parses stderr/stdout from a build or runtime failure to locate the source
   * file(s) that caused the error. Returns a ranked list with the most likely
   * root cause first.
   *
   * @param stderr - The stderr (or combined stdout+stderr) output from the failed command
   * @param repoRoot - Absolute path to the repository root
   * @returns Array of LocatedError objects, most-likely-cause first
   */
  locate(stderr: string, repoRoot: string): LocatedError[] {
    const results: LocatedError[] = [];
    const seenFiles = new Set<string>();

    const lines = stderr.split('\n');

    for (const line of lines) {
      let located: LocatedError | null = null;

      // Priority 1: TypeScript compiler pattern
      // e.g. src/cli/index.ts(14,33): error TS6059: File '...'
      located = this.parseTypeScriptError(line, repoRoot);
      if (located && !seenFiles.has(located.filePath)) {
        seenFiles.add(located.filePath);
        results.push(located);
        continue;
      }

      // Priority 2: Node.js stack trace pattern
      // e.g. at Object.<anonymous> (/path/to/file.js:12:5)
      located = this.parseNodeStackTrace(line, repoRoot);
      if (located && !seenFiles.has(located.filePath)) {
        seenFiles.add(located.filePath);
        results.push(located);
        continue;
      }

      // Priority 3: Cannot find module pattern
      // e.g. Error: Cannot find module 'lodash'
      // e.g. Error: Cannot find module './utils/parse'
      located = this.parseModuleNotFound(line, repoRoot);
      if (located && !seenFiles.has(located.filePath)) {
        seenFiles.add(located.filePath);
        results.push(located);
        continue;
      }
    }

    // Deduplicate and sort: syntax/type errors first, then module-not-found, then runtime
    results.sort((a, b) => {
      const priority: Record<string, number> = {
        'syntax': 0, 'type': 1, 'module-not-found': 2, 'runtime': 3, 'unknown': 4
      };
      return (priority[a.errorType] || 4) - (priority[b.errorType] || 4);
    });

    return results;
  }

  /**
   * Provides the fallback target file using the same existence check the CLI
   * originally used (v2 correction: preserves the fs.existsSync behavior).
   */
  getFallbackTargetFile(repoRoot: string): string {
    if (fs.existsSync(path.join(repoRoot, 'index.js'))) {
      return 'index.js';
    }
    return 'src/index.js';
  }

  // -------------------------------------------------------------------------
  // Pattern parsers
  // -------------------------------------------------------------------------

  private parseTypeScriptError(line: string, repoRoot: string): LocatedError | null {
    // Pattern: path/to/file.ts(12,5): error TS2345: ...
    // Also matches: path/to/file.tsx(12,5): error TS2345: ...
    const match = line.match(/^([^\s(]+\.tsx?)\((\d+),(\d+)\):\s*error\s+(TS\d+):\s*(.*)/);
    if (match) {
      const [, rawPath, lineStr, colStr, tsCode, message] = match;
      const filePath = this.resolveRelativePath(rawPath, repoRoot);
      return {
        filePath,
        line: parseInt(lineStr, 10),
        column: parseInt(colStr, 10),
        errorType: 'type',
        rawMessage: `${tsCode}: ${message.trim()}`
      };
    }
    return null;
  }

  private parseNodeStackTrace(line: string, repoRoot: string): LocatedError | null {
    // Pattern: at Something (/absolute/path/to/file.js:12:5)
    // Pattern: at /absolute/path/to/file.js:12:5
    // Pattern: at Something (D:\path\to\file.ts:12:5) — Windows drive letter
    const match = line.match(/at\s+(?:[^\s(]*\s+)?\(?([A-Za-z]:[^:)]+|[^:)]+):(\d+):(\d+)\)?/);
    if (match) {
      const [, rawPath, lineStr, colStr] = match;

      // Skip node_modules and internal Node paths
      if (rawPath.includes('node_modules') || rawPath.startsWith('node:') || rawPath.startsWith('internal/')) {
        return null;
      }

      const filePath = this.resolveRelativePath(rawPath, repoRoot);

      return {
        filePath,
        line: parseInt(lineStr, 10),
        column: parseInt(colStr, 10),
        errorType: 'runtime',
        rawMessage: line.trim()
      };
    }
    return null;
  }

  private parseModuleNotFound(line: string, repoRoot: string): LocatedError | null {
    // Pattern: Cannot find module 'something'
    // Pattern: Module not found: Error: Can't resolve 'something'
    const match = line.match(/(?:Cannot find module|Can't resolve|Module not found[^']*)\s+'([^']+)'/);
    if (match) {
      const moduleName = match[1];

      // Is this a local file path (starts with . or /) or an npm package name?
      if (moduleName.startsWith('.') || moduleName.startsWith('/')) {
        // Local file — resolve it relative to repoRoot
        const resolved = this.resolveLocalModule(moduleName, repoRoot);
        return {
          filePath: resolved,
          errorType: 'module-not-found',
          missingDependency: false,
          rawMessage: `Cannot find module '${moduleName}'`
        };
      } else {
        // npm package name — check if it's in package.json dependencies
        const isDeclaredDep = this.isDeclaredDependency(moduleName, repoRoot);
        return {
          filePath: moduleName,  // not a real file path — it's a package name
          errorType: 'module-not-found',
          missingDependency: true,
          rawMessage: `Cannot find module '${moduleName}'${isDeclaredDep ? ' (declared in package.json but not installed)' : ' (not in package.json)'}`
        };
      }
    }
    return null;
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private resolveRelativePath(rawPath: string, repoRoot: string): string {
    // Normalize the path and make it relative to repoRoot
    const normalized = path.normalize(rawPath);

    if (path.isAbsolute(normalized)) {
      const rel = path.relative(repoRoot, normalized);
      // If the relative path starts with .., it's outside the repo — return as-is
      if (rel.startsWith('..')) {
        return normalized;
      }
      return rel.split(path.sep).join('/');
    }

    // Already relative — normalize separators
    return normalized.split(path.sep).join('/');
  }

  private resolveLocalModule(moduleName: string, repoRoot: string): string {
    // Try to resolve the module name to a real file
    const extensions = ['.js', '.ts', '.tsx', '.jsx', '.mjs', '.cjs', ''];
    const basePath = path.resolve(repoRoot, moduleName);

    for (const ext of extensions) {
      const candidate = basePath + ext;
      if (fs.existsSync(candidate)) {
        return path.relative(repoRoot, candidate).split(path.sep).join('/');
      }
    }

    // Try as directory with index file
    for (const ext of ['.js', '.ts', '.tsx', '.jsx']) {
      const candidate = path.join(basePath, `index${ext}`);
      if (fs.existsSync(candidate)) {
        return path.relative(repoRoot, candidate).split(path.sep).join('/');
      }
    }

    // Return the raw module name as a relative path (best effort)
    return moduleName.split(path.sep).join('/');
  }

  private isDeclaredDependency(packageName: string, repoRoot: string): boolean {
    try {
      const pkgJsonPath = path.join(repoRoot, 'package.json');
      if (!fs.existsSync(pkgJsonPath)) return false;

      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      const allDeps = {
        ...(pkgJson.dependencies || {}),
        ...(pkgJson.devDependencies || {}),
        ...(pkgJson.peerDependencies || {}),
        ...(pkgJson.optionalDependencies || {})
      };

      // Check base package name (e.g., '@scope/package' from '@scope/package/subpath')
      const baseName = packageName.startsWith('@')
        ? packageName.split('/').slice(0, 2).join('/')
        : packageName.split('/')[0];

      return baseName in allDeps;
    } catch {
      return false;
    }
  }
}
