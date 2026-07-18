// TODO: port to Rust for the security-critical path

import * as fs from 'fs';
import * as path from 'path';

export interface NetworkViolation {
  timestamp: string;
  type: string; // 'net' | 'http' | 'https' | 'fetch' | 'dgram' | 'exec'
  target: string;
  details?: any;
}

export interface BehaviorMonitor {
  violationsFile: string;
  getViolations(): NetworkViolation[];
  clearViolations(): void;
}

export class LocalBehaviorMonitor implements BehaviorMonitor {
  violationsFile: string;

  constructor(sandboxPath: string) {
    // Write violations log to the root of the temporary sandbox path
    this.violationsFile = path.join(sandboxPath, 'anchor-violations.json');
  }

  getViolations(): NetworkViolation[] {
    if (!fs.existsSync(this.violationsFile)) {
      return [];
    }

    try {
      const content = fs.readFileSync(this.violationsFile, 'utf8').trim();
      if (!content) return [];
      return JSON.parse(content) as NetworkViolation[];
    } catch (err: any) {
      console.error(`[BehaviorMonitor] Failed to read violations file: ${err.message}`);
      return [];
    }
  }

  clearViolations(): void {
    if (fs.existsSync(this.violationsFile)) {
      try {
        fs.writeFileSync(this.violationsFile, '[]', 'utf8');
      } catch (err: any) {
        console.error(`[BehaviorMonitor] Failed to clear violations file: ${err.message}`);
      }
    }
  }
}
