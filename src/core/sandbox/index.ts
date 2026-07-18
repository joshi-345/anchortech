// TODO: port to Rust for the security-critical path

import * as fs from 'fs';
import * as path from 'path';
import { exec, spawn } from 'child_process';

export interface SandboxResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

export interface SandboxProvider {
  workspacePath: string;
  sandboxPath: string;
  initialize(): Promise<void>;
  execute(command: string, args: string[], env?: Record<string, string>): Promise<SandboxResult>;
  writeFile(relativePath: string, content: string): Promise<void>;
  readFile(relativePath: string): Promise<string>;
  cleanup(): Promise<void>;
}

/**
 * Docker Sandbox Provider (compliant with architecture specs; throws error if Docker unavailable)
 */
export class DockerSandboxProvider implements SandboxProvider {
  workspacePath: string;
  sandboxPath: string;
  private containerName: string;

  constructor(workspacePath: string) {
    this.workspacePath = path.resolve(workspacePath);
    this.containerName = `anchor-sandbox-${Date.now()}`;
    // Mount scratch dir inside host workspace temp folder
    this.sandboxPath = path.join(this.workspacePath, '.anchor-sandbox', this.containerName);
  }

  async initialize(): Promise<void> {
    // Ensure Docker is installed
    try {
      await this.runCmd('docker --version');
    } catch {
      throw new Error('Docker is not installed or running. DockerSandboxProvider cannot initialize.');
    }

    // Setup scratch directory
    if (!fs.existsSync(this.sandboxPath)) {
      fs.mkdirSync(this.sandboxPath, { recursive: true });
    }

    // Copy repository files to sandbox path
    this.copyDirectorySync(this.workspacePath, this.sandboxPath);
  }

  async execute(command: string, args: string[], env?: Record<string, string>): Promise<SandboxResult> {
    const fullCmd = [command, ...args].join(' ');
    // Spin up a locked down container
    // --network=none disables external network
    // --read-only maps container OS root as read-only
    // cgroup limits: --memory=512m --cpus=1.0
    const dockerCmd = `docker run --rm --name ${this.containerName}-run --network=none --read-only --memory=512m --cpus=1.0 -v "${this.sandboxPath}":/app -w /app node:20-slim sh -c "${fullCmd.replace(/"/g, '\\"')}"`;

    try {
      const { stdout, stderr } = await this.runCmd(dockerCmd, env);
      return { stdout, stderr, exitCode: 0 };
    } catch (error: any) {
      return {
        stdout: error.stdout || '',
        stderr: error.stderr || error.message || '',
        exitCode: error.code !== undefined ? error.code : 1,
      };
    }
  }

  async writeFile(relativePath: string, content: string): Promise<void> {
    const filePath = path.join(this.sandboxPath, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
  }

  async readFile(relativePath: string): Promise<string> {
    const filePath = path.join(this.sandboxPath, relativePath);
    return fs.readFileSync(filePath, 'utf8');
  }

  async cleanup(): Promise<void> {
    if (fs.existsSync(this.sandboxPath)) {
      fs.rmSync(this.sandboxPath, { recursive: true, force: true });
    }
  }

  private runCmd(cmd: string, env?: Record<string, string>): Promise<{ stdout: string; stderr: string }> {
    return new Promise((resolve, reject) => {
      exec(cmd, { env: { ...process.env, ...env } }, (error, stdout, stderr) => {
        if (error) {
          (error as any).stdout = stdout;
          (error as any).stderr = stderr;
          reject(error);
        } else {
          resolve({ stdout, stderr });
        }
      });
    });
  }

  private copyDirectorySync(src: string, dest: string) {
    fs.mkdirSync(dest, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.name === '.git' || entry.name === '.anchor-sandbox' || entry.name === 'node_modules') {
        continue;
      }

      if (entry.isDirectory()) {
        this.copyDirectorySync(srcPath, destPath);
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }
}

/**
 * Local Filesystem Overlay Sandbox Provider (used when Docker is not installed/running)
 */
export class LocalDirectorySandboxProvider implements SandboxProvider {
  workspacePath: string;
  sandboxPath: string;
  private sandboxId: string;

  constructor(workspacePath: string) {
    this.workspacePath = path.resolve(workspacePath);
    this.sandboxId = `sandbox-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
    this.sandboxPath = path.join(this.workspacePath, '.anchor-sandbox', this.sandboxId);
  }

  async initialize(): Promise<void> {
    // 1. Create sandbox directory
    fs.mkdirSync(this.sandboxPath, { recursive: true });

    // 2. Copy source files, ignoring node_modules, git, and existing sandbox directories
    this.copyDirectorySync(this.workspacePath, this.sandboxPath);

    // 3. Find and copy behavior monitor preload script
    const possiblePreloadPaths = [
      path.join(__dirname, '../behavior_monitor/preload.js'),
      path.join(__dirname, '../../src/core/behavior_monitor/preload.js'),
      path.join(this.workspacePath, 'src/core/behavior_monitor/preload.js')
    ];
    let preloadSourcePath = '';
    for (const p of possiblePreloadPaths) {
      if (fs.existsSync(p)) {
        preloadSourcePath = p;
        break;
      }
    }
    if (preloadSourcePath) {
      try {
        fs.copyFileSync(preloadSourcePath, path.join(this.sandboxPath, 'sandbox-preload.js'));
      } catch (err: any) {
        console.warn(`[LocalSandbox] Warning: Failed to copy preload.js: ${err.message}`);
      }
    }

    // 4. Perform Windows-optimized Junction link of node_modules to avoid copying gigabytes
    const hostNodeModules = path.join(this.workspacePath, 'node_modules');
    const sandboxNodeModules = path.join(this.sandboxPath, 'node_modules');
    if (fs.existsSync(hostNodeModules)) {
      try {
        fs.symlinkSync(hostNodeModules, sandboxNodeModules, 'junction');
      } catch (err: any) {
        console.warn(`[LocalSandbox] Warning: Could not create junction link for node_modules: ${err.message}. Falling back to copy.`);
        this.copyDirectorySync(hostNodeModules, sandboxNodeModules);
      }
    }
  }

  async execute(command: string, args: string[], env?: Record<string, string>): Promise<SandboxResult> {
    return new Promise((resolve) => {
      // Check if sandbox-preload.js was copied successfully
      const preloadDestPath = path.join(this.sandboxPath, 'sandbox-preload.js');
      const isPreloadAvailable = fs.existsSync(preloadDestPath);

      const runEnv: Record<string, string> = {
        ...process.env,
        ...env,
      } as Record<string, string>;

      if (isPreloadAvailable) {
        // Enforce behavior monitoring by preloading our hook script
        runEnv['NODE_OPTIONS'] = `--require "./sandbox-preload.js"`;
        runEnv['ANCHOR_VIOLATIONS_FILE'] = path.join(this.sandboxPath, 'anchor-violations.json');
      }

      // Execute command inside the sandbox directory
      const options = {
        cwd: this.sandboxPath,
        env: runEnv,
        shell: process.platform === 'win32' ? 'cmd.exe' : '/bin/sh'
      };

      // Wrap command name for Windows commands if needed (e.g. npm -> npm.cmd)
      let execCmd = command;
      if (process.platform === 'win32') {
        if (command === 'npm') {
          execCmd = 'npm.cmd';
        } else if (command === 'npx') {
          execCmd = 'npx.cmd';
        }
      }

      const child = spawn(execCmd, args, options);
      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (data) => {
        stdout += data.toString();
      });

      child.stderr.on('data', (data) => {
        stderr += data.toString();
      });

      child.on('close', (code) => {
        resolve({
          stdout,
          stderr,
          exitCode: code !== null ? code : 1,
        });
      });

      child.on('error', (err) => {
        resolve({
          stdout,
          stderr: stderr + `\nExecution Error: ${err.message}`,
          exitCode: 127,
        });
      });
    });
  }

  async writeFile(relativePath: string, content: string): Promise<void> {
    const filePath = path.join(this.sandboxPath, relativePath);
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf8');
  }

  async readFile(relativePath: string): Promise<string> {
    const filePath = path.join(this.sandboxPath, relativePath);
    return fs.readFileSync(filePath, 'utf8');
  }

  async cleanup(): Promise<void> {
    const sandboxNodeModules = path.join(this.sandboxPath, 'node_modules');
    
    // Safety check: always remove symlinks/junctions first to avoid deleting the source directory's contents
    if (fs.existsSync(sandboxNodeModules)) {
      const lstat = fs.lstatSync(sandboxNodeModules);
      if (lstat.isSymbolicLink() || lstat.isDirectory()) {
        try {
          fs.unlinkSync(sandboxNodeModules);
        } catch {
          // If unlinkSync fails (e.g. junction on Windows needs rmdir instead of unlink), use rmdir
          try {
            fs.rmdirSync(sandboxNodeModules);
          } catch (err: any) {
            console.error(`[LocalSandbox] Failed to remove junction: ${err.message}`);
          }
        }
      }
    }

    if (fs.existsSync(this.sandboxPath)) {
      fs.rmSync(this.sandboxPath, { recursive: true, force: true });
    }
  }

  private copyDirectorySync(src: string, dest: string) {
    fs.mkdirSync(dest, { recursive: true });
    const entries = fs.readdirSync(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.name === '.git' || entry.name === '.anchor-sandbox' || entry.name === 'node_modules') {
        continue;
      }

      if (entry.isDirectory()) {
        this.copyDirectorySync(srcPath, destPath);
      } else {
        fs.copyFileSync(srcPath, destPath);
      }
    }
  }
}

/**
 * Factory function to retrieve the available SandboxProvider based on Docker accessibility
 */
export async function getSandboxProvider(workspacePath: string): Promise<SandboxProvider> {
  const { exec } = require('child_process');
  
  const isDockerRunning = await new Promise<boolean>((resolve) => {
    exec('docker ps', (error: any) => {
      resolve(!error);
    });
  });

  if (isDockerRunning) {
    return new DockerSandboxProvider(workspacePath);
  } else {
    return new LocalDirectorySandboxProvider(workspacePath);
  }
}
