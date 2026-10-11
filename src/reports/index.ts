import * as readline from 'readline';
import { ConfidenceScore, formatConfidence } from '../core/confidence';

export interface ReportData {
  repoName: string;
  success: boolean;
  attemptsCount: number;
  exitCode: number;
  astDiffDerivedBullets: string[];
  outboundConnections: string[];
  secretsScrubbedCount: number;
  tokenCount: number;
  costEstimate: number;
  confidence?: ConfidenceScore;       // W4: optional confidence score
  consensusNote?: string;             // W6: optional consensus display
}

export function generateReport(data: ReportData): string {
  const statusStr = data.success ? '\x1b[32mPASSING\x1b[0m' : `\x1b[31mFAILED_AFTER_${data.attemptsCount}_ATTEMPTS\x1b[0m`;
  
  const summaryBullets = data.astDiffDerivedBullets.length > 0 
    ? data.astDiffDerivedBullets.map(b => `• ${b}`).join('\n') 
    : '• No structural changes suggested.';

  const checkMark = '\x1b[32m✔\x1b[0m';
  const crossMark = '\x1b[31m✘\x1b[0m';

  const hasOutbound = data.outboundConnections.length > 0;
  const outboundCheck = hasOutbound ? crossMark : checkMark;
  const outboundStatus = hasOutbound 
    ? `\x1b[31m${data.outboundConnections.length} attempts detected\x1b[0m (${data.outboundConnections.join(', ')})`
    : 'none';

  const secretsCheck = checkMark; // Always passing since we scrubbed them
  const secretsStatus = data.secretsScrubbedCount > 0
    ? `\x1b[33m${data.secretsScrubbedCount} detected and replaced before any API call\x1b[0m`
    : '0 detected';

  const buildCheck = data.success ? checkMark : crossMark;
  const buildStatus = `exit code ${data.exitCode} after ${data.attemptsCount} attempt(s)`;

  return `
======================= ANCHOR SECURITY & REPAIR REPORT =======================
Repo: ${data.repoName}
Status: ${statusStr}

[Repair Summary]
${summaryBullets}

[Security Health Check]
${outboundCheck} Outbound Connections: ${outboundStatus}
${secretsCheck} Secrets Scrubbed: ${secretsStatus}
${buildCheck} Build Status: ${buildStatus}

[Cost]
~${data.tokenCount} tokens across ${data.attemptsCount} AI calls (~$${data.costEstimate.toFixed(4)})
${data.confidence ? `
[Confidence] ${formatConfidence(data.confidence)}` : ''}${data.consensusNote ? `
[Consensus] ${data.consensusNote}` : ''}

[?] Press [Y] to apply, [D] for full diff, [N] to discard.
`;
}

/**
 * Native, zero-dependency TTY keystroke prompt
 */
export function promptUserDecision(): Promise<'y' | 'd' | 'n'> {
  return new Promise((resolve) => {
    readline.emitKeypressEvents(process.stdin);
    
    const isTTY = process.stdin.isTTY;
    if (isTTY) {
      process.stdin.setRawMode(true);
    }
    
    // Clear buffer
    process.stdin.resume();

    const handleKey = (str: string, key: any) => {
      const choice = (str || '').toLowerCase();
      if (choice === 'y' || choice === 'd' || choice === 'n') {
        process.stdin.off('keypress', handleKey);
        if (isTTY) {
          process.stdin.setRawMode(false);
        }
        resolve(choice as 'y' | 'd' | 'n');
      } else if (key && key.ctrl && key.name === 'c') {
        process.stdin.off('keypress', handleKey);
        if (isTTY) {
          process.stdin.setRawMode(false);
        }
        process.exit(130);
      }
    };

    process.stdin.on('keypress', handleKey);
  });
}
