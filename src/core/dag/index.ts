import { LockfileData, LockfilePackage } from '../lockfile_parser';

export interface DAGNode {
  name: string;
  version: string;
  path: string;
  dependencies: string[]; // paths of resolved dependencies
  parents: string[]; // paths of packages depending on this node
}

export interface ClashingParent {
  parentPath: string;
  parentName: string;
  parentVersion: string;
  requestedRange: string;
}

export interface VersionClash {
  version: string;
  path: string;
  requestingParents: ClashingParent[];
}

export interface DependencyConflict {
  packageName: string;
  clashes: VersionClash[];
}

export class DependencyDAG {
  nodes: Map<string, DAGNode> = new Map();
  conflicts: DependencyConflict[] = [];

  constructor(lockfileData: LockfileData) {
    this.build(lockfileData);
  }

  private build(lockfileData: LockfileData) {
    const { packages } = lockfileData;

    // 1. Initialize DAG nodes for all packages in the lockfile
    for (const [pkgPath, pkg] of Object.entries(packages)) {
      this.nodes.set(pkgPath, {
        name: pkg.name,
        version: pkg.version,
        path: pkgPath,
        dependencies: [],
        parents: [],
      });
    }

    // 2. Resolve dependencies according to npm path resolution algorithm
    for (const [pkgPath, pkg] of Object.entries(packages)) {
      const node = this.nodes.get(pkgPath)!;
      const combinedDeps = {
        ...pkg.dependencies,
        ...pkg.devDependencies,
      };

      for (const [depName, range] of Object.entries(combinedDeps)) {
        const resolvedPath = this.resolveDependencyPath(pkgPath, depName, packages);
        if (resolvedPath && this.nodes.has(resolvedPath)) {
          node.dependencies.push(resolvedPath);
          this.nodes.get(resolvedPath)!.parents.push(pkgPath);
        }
      }
    }

    // 3. Detect version conflicts (same package name installed with different versions)
    const packagesByName = new Map<string, string[]>(); // name -> list of package paths
    for (const [pkgPath, node] of this.nodes.entries()) {
      const list = packagesByName.get(node.name) || [];
      list.push(pkgPath);
      packagesByName.set(node.name, list);
    }

    for (const [name, paths] of packagesByName.entries()) {
      if (paths.length > 1) {
        // Collect version clashes
        const clashes: VersionClash[] = [];
        for (const path of paths) {
          const node = this.nodes.get(path)!;
          const requestingParents: ClashingParent[] = [];

          // Find parents and the ranges they requested
          for (const parentPath of node.parents) {
            const parentNode = this.nodes.get(parentPath);
            const parentRaw = packages[parentPath];
            if (parentNode && parentRaw) {
              const combinedDeps = { ...parentRaw.dependencies, ...parentRaw.devDependencies };
              const requestedRange = combinedDeps[name] || '*';
              requestingParents.push({
                parentPath,
                parentName: parentNode.name,
                parentVersion: parentNode.version,
                requestedRange,
              });
            }
          }

          clashes.push({
            version: node.version,
            path,
            requestingParents,
          });
        }

        this.conflicts.push({
          packageName: name,
          clashes,
        });
      }
    }
  }

  /**
   * Resolves a dependency path by walking up from the parent path towards the root.
   */
  private resolveDependencyPath(
    parentPath: string,
    depName: string,
    packages: { [path: string]: LockfilePackage }
  ): string | null {
    const parts = parentPath.split('/');
    
    // Iterate from current deep directory level up to root
    while (parts.length > 0) {
      // Reconstruct path: parts + node_modules + depName
      // example: node_modules/parent/node_modules/child -> check node_modules/parent/node_modules/child/node_modules/depName
      const candidatePath = [...parts, 'node_modules', depName].join('/');
      if (packages[candidatePath]) {
        return candidatePath;
      }
      parts.pop(); // step up one folder
    }

    // Direct root check
    const rootPath = `node_modules/${depName}`;
    if (packages[rootPath]) {
      return rootPath;
    }

    return null;
  }
}
