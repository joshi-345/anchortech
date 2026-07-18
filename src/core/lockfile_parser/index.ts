import * as fs from 'fs';

export interface LockfilePackage {
  name: string;
  version: string;
  resolved?: string;
  dependencies?: { [key: string]: string };
  devDependencies?: { [key: string]: string };
}

export interface LockfileData {
  name: string;
  version: string;
  packages: { [path: string]: LockfilePackage };
}

export interface LockfileParser {
  parse(filePath: string): LockfileData;
}

export class NpmLockfileParser implements LockfileParser {
  parse(filePath: string): LockfileData {
    if (!fs.existsSync(filePath)) {
      throw new Error(`Lockfile not found at: ${filePath}`);
    }

    const content = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(content);

    // Support package-lock.json formats
    const resultPackages: { [path: string]: LockfilePackage } = {};

    if (parsed.packages) {
      // Modern v2 / v3 format
      for (const [pkgPath, pkgInfo] of Object.entries(parsed.packages)) {
        if (pkgPath === '') continue; // Skip root package metadata

        // Extract package name from path (e.g. "node_modules/lodash" -> "lodash")
        // Or "node_modules/parent/node_modules/child" -> "child"
        const parts = pkgPath.split('node_modules/');
        const name = parts[parts.length - 1];

        // Ensure we only include real package records that have version
        if (pkgInfo && (pkgInfo as any).version) {
          resultPackages[pkgPath] = {
            name,
            version: (pkgInfo as any).version,
            resolved: (pkgInfo as any).resolved,
            dependencies: (pkgInfo as any).dependencies,
            devDependencies: (pkgInfo as any).devDependencies,
          };
        }
      }
    } else if (parsed.dependencies) {
      // Legacy v1 format fallback
      const walkDependencies = (deps: any, parentPath = '') => {
        for (const [name, info] of Object.entries(deps)) {
          const currentPath = parentPath ? `${parentPath}/node_modules/${name}` : `node_modules/${name}`;
          if (info && (info as any).version) {
            resultPackages[currentPath] = {
              name,
              version: (info as any).version,
              resolved: (info as any).resolved,
              dependencies: (info as any).requires,
            };
            if ((info as any).dependencies) {
              walkDependencies((info as any).dependencies, currentPath);
            }
          }
        }
      };
      walkDependencies(parsed.dependencies);
    }

    return {
      name: parsed.name || 'unnamed-project',
      version: parsed.version || '1.0.0',
      packages: resultPackages,
    };
  }
}
