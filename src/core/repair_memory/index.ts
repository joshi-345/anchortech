// src/core/repair_memory/index.ts
//
// W7 — Repair Memory
//
// Cross-run persistence of successful repair patches. When the same error
// signature appears against the same file content hash, the stored patch is
// replayed directly (zero LLM calls). Stored as .anchor/repair_memory.json
// in the target repo, gitignored by default.

import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

export interface RepairMemoryEntry {
  fileHash: string;
  errorSignature: string;
  successfulPatch: string;
  timesReused: number;
  lastUsed: string;       // ISO timestamp
}

export class RepairMemory {
  private entries: RepairMemoryEntry[] = [];
  private filePath: string;

  constructor(repoRoot: string) {
    const anchorDir = path.join(repoRoot, '.anchor');
    this.filePath = path.join(anchorDir, 'repair_memory.json');

    // Ensure .anchor directory exists
    if (!fs.existsSync(anchorDir)) {
      fs.mkdirSync(anchorDir, { recursive: true });
    }

    // Load existing memory
    if (fs.existsSync(this.filePath)) {
      try {
        const raw = fs.readFileSync(this.filePath, 'utf8');
        this.entries = JSON.parse(raw);
      } catch {
        // Corrupted file — start fresh
        this.entries = [];
      }
    }
  }

  /**
   * Look up a stored repair patch by file hash and normalized error signature.
   */
  lookup(fileHash: string, errorSignature: string): RepairMemoryEntry | null {
    const normalizedSig = this.normalizeErrorSignature(errorSignature);

    for (const entry of this.entries) {
      if (entry.fileHash === fileHash && entry.errorSignature === normalizedSig) {
        // Update reuse stats
        entry.timesReused++;
        entry.lastUsed = new Date().toISOString();
        this.save();
        return entry;
      }
    }

    return null;
  }

  /**
   * Store a successful repair patch for future replay.
   */
  store(entry: Omit<RepairMemoryEntry, 'timesReused' | 'lastUsed'>): void {
    const normalizedSig = this.normalizeErrorSignature(entry.errorSignature);

    // Check if an entry already exists for this hash+signature
    const existing = this.entries.find(
      e => e.fileHash === entry.fileHash && e.errorSignature === normalizedSig
    );

    if (existing) {
      // Update the existing entry with the new patch
      existing.successfulPatch = entry.successfulPatch;
      existing.lastUsed = new Date().toISOString();
    } else {
      this.entries.push({
        fileHash: entry.fileHash,
        errorSignature: normalizedSig,
        successfulPatch: entry.successfulPatch,
        timesReused: 0,
        lastUsed: new Date().toISOString()
      });
    }

    this.save();
  }

  /**
   * Normalize an error signature by stripping line numbers, absolute paths,
   * and timestamps so that logically identical errors match even if they
   * come from slightly different line positions or directory structures.
   */
  normalizeErrorSignature(stderr: string): string {
    let normalized = stderr;

    // Strip line numbers from TypeScript errors: file.ts(42,5) → file.ts
    normalized = normalized.replace(/\.tsx?\(\d+,\d+\)/g, '.ts');

    // Strip line:col from stack traces: file.js:42:5 → file.js
    normalized = normalized.replace(/\.(js|ts|tsx|jsx|mjs|cjs):\d+:\d+/g, '.$1');

    // Strip absolute paths — keep only the basename or relative tail
    normalized = normalized.replace(/[A-Za-z]:\\[^\s:]+\\/g, '');  // Windows
    normalized = normalized.replace(/\/[^\s:]*\//g, '/');           // Unix

    // Strip timestamps
    normalized = normalized.replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[^\s]*/g, '');

    // Collapse whitespace
    normalized = normalized.replace(/\s+/g, ' ').trim();

    return normalized;
  }

  /**
   * Compute a SHA-256 hash of file content for content-addressable lookup.
   */
  static hashContent(content: string): string {
    return crypto.createHash('sha256').update(content).digest('hex');
  }

  /**
   * Returns the number of stored entries.
   */
  get size(): number {
    return this.entries.length;
  }

  private save(): void {
    try {
      fs.writeFileSync(this.filePath, JSON.stringify(this.entries, null, 2), 'utf8');
    } catch {
      // Best-effort persistence — don't crash the repair loop
    }
  }
}
