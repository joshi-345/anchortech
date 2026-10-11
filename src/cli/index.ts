import { Command } from 'commander';
import * as dotenv from 'dotenv';
import * as path from 'path';
import * as fs from 'fs';
import { getSandboxProvider } from '../core/sandbox';
import { LocalBehaviorMonitor } from '../core/behavior_monitor';
import { NpmLockfileParser } from '../core/lockfile_parser';
import { DependencyDAG } from '../core/dag';
import { ConflictResolver } from '../core/dag/resolver';
import { SecretScrubber } from '../core/secret_scrubber';
import { ASTDiffEngine } from '../core/ast_diff';
import { AiRepairAgent, AnthropicLLMProvider, GeminiLLMProvider, ConsensusResult, RepairPatch } from '../core/ai_repair_agent';
import { ErrorLocator } from '../core/error_locator';
import { generateReport, promptUserDecision, ReportData } from '../reports';
import { runRotBenchMini } from '../core/bench';

// Load environment variables from .env file if available
dotenv.config();

const program = new Command();

program
  .name('anchor')
  .description('Anchor — Restore broken repositories and audit dependencies inside a sandbox')
  .version('1.0.0');

/**
 * COMMAND: anchor clone <url>
 */
program
  .command('clone <url>')
  .description('Clone a remote repository and inspect its dependency health')
  .action(async (url: string) => {
    const repoName = url.split('/').pop()?.replace(/\.git$/, '') || 'cloned-repo';
    const targetDir = path.resolve(process.cwd(), repoName);
    console.log(`[Anchor CLI] Cloning repository from ${url} into ${targetDir}...`);

    const { execSync } = require('child_process');
    try {
      execSync(`git clone ${url} "${targetDir}"`, { stdio: 'inherit' });
      console.log(`[Anchor CLI] Clone completed. Running analysis on ${targetDir}...`);
      await runDiagnostics(targetDir);
    } catch (err: any) {
      console.error(`[Anchor CLI] Clone failed: ${err.message}`);
    }
  });

/**
 * COMMAND: anchor run [path]
 */
program
  .command('run [path]')
  .description('Scan, compile, and run behavioral audits on a repository in the sandbox')
  .option('-s, --sandbox <type>', 'Sandbox provider: local or docker', 'local')
  .action(async (targetPath?: string, options?: { sandbox: string }) => {
    const resolvedPath = path.resolve(targetPath || '.');
    console.log(`[Anchor CLI] Running diagnostics on: ${resolvedPath}`);
    await runDiagnostics(resolvedPath);
  });

/**
 * COMMAND: anchor upgrade [path]
 */
program
  .command('upgrade [path]')
  .description('Attempt automated AI repair and dependency upgrade inside the sandbox')
  .option('-s, --sandbox <type>', 'Sandbox provider: local or docker', 'local')
  .option('--no-consensus', 'Skip multi-model consensus check (saves one LLM call)')
  .action(async (targetPath?: string, options?: { sandbox: string; consensus: boolean }) => {
    const resolvedPath = path.resolve(targetPath || '.');
    console.log(`[Anchor CLI] Running automated repair workflow on: ${resolvedPath}`);
    await runRepairWorkflow(resolvedPath, options?.consensus !== false);
  });

/**
 * COMMAND: anchor bench
 */
program
  .command('bench')
  .description('Run the Rot-Bench-mini evaluation harness against pre-configured fixtures')
  .action(async () => {
    console.log(`[Anchor CLI] Starting Rot-Bench-mini evaluation harness...`);
    await runRotBenchMini();
  });

/**
 * Diagnostics Helper
 */
async function runDiagnostics(targetPath: string) {
  const repoName = path.basename(targetPath);
  const provider = await getSandboxProvider(targetPath);
  await provider.initialize();

  const monitor = new LocalBehaviorMonitor(provider.sandboxPath);

  // 1. Lockfile & Conflict Detection
  let conflictSummary = 'None';
  const lockfilePath = path.join(targetPath, 'package-lock.json');
  if (fs.existsSync(lockfilePath)) {
    try {
      const parser = new NpmLockfileParser();
      const lockData = parser.parse(lockfilePath);
      const dag = new DependencyDAG(lockData);
      if (dag.conflicts.length > 0) {
        conflictSummary = dag.conflicts.map(c => `${c.packageName} (${c.clashes.map(k => k.version).join(', ')})`).join('; ');
      }
    } catch {
      // Ignore lockfile parse errors in diagnostics
    }
  }

  // 2. Execute build inside sandbox
  console.log(`[Anchor CLI] Executing build task in sandbox...`);
  const buildResult = await provider.execute('npm', ['run', 'build']);

  // 3. Collect network violations
  const violations = monitor.getViolations();
  const outboundCalls = violations.map(v => `${v.type}: ${v.target}`);

  // 4. Derive AST bullets from real build output — never hardcode
  let astBullets: string[] = [];
  if (buildResult.exitCode === 0) {
    astBullets = ['Build passed — no structural modifications required.'];
  } else {
    // Extract real error lines from stderr/stdout
    const rawOutput = (buildResult.stderr || buildResult.stdout || '').trim();
    const errorLines = rawOutput
      .split('\n')
      .filter((line: string) => /error|ERR!|failed|cannot find|SyntaxError|TypeError|ReferenceError/i.test(line))
      .slice(0, 5)  // cap at 5 most relevant lines
      .map((line: string) => line.trim());

    if (errorLines.length > 0) {
      astBullets = errorLines;
    } else {
      astBullets = [`Build exited with code ${buildResult.exitCode}. Run 'anchor upgrade' to attempt automated repair.`];
    }
  }

  // 5. Scrub check on build output
  const scrubber = new SecretScrubber();
  const scrubCheck = scrubber.scrub(buildResult.stdout + '\n' + buildResult.stderr);

  const reportData: ReportData = {
    repoName,
    success: buildResult.exitCode === 0,
    attemptsCount: 1,
    exitCode: buildResult.exitCode,
    astDiffDerivedBullets: astBullets,
    outboundConnections: outboundCalls,
    secretsScrubbedCount: scrubCheck.secretsCount,
    tokenCount: 0,
    costEstimate: 0
  };

  console.log(generateReport(reportData));
  await provider.cleanup();
}

/**
 * Repair Workflow Helper
 */
async function runRepairWorkflow(targetPath: string, enableConsensus: boolean = true) {
  const repoName = path.basename(targetPath);
  const provider = await getSandboxProvider(targetPath);
  await provider.initialize();

  const monitor = new LocalBehaviorMonitor(provider.sandboxPath);

  // 1. Initial build execution
  console.log(`[Anchor CLI] Running initial sandbox build check...`);
  let buildResult = await provider.execute('npm', ['run', 'build']);

  // 2. Lockfile conflict detection + structured resolution
  const lockfilePath = path.join(targetPath, 'package-lock.json');
  let conflictSummary = 'None';
  if (fs.existsSync(lockfilePath)) {
    try {
      const parser = new NpmLockfileParser();
      const lockData = parser.parse(lockfilePath);
      const dag = new DependencyDAG(lockData);

      if (dag.conflicts.length > 0) {
        const resolver = new ConflictResolver();
        const resolution = resolver.resolve(dag.conflicts);

        if (resolution.applied) {
          // Inject npm overrides into the sandbox copy of package.json
          // so that `npm install` inside the sandbox can succeed.
          const sandboxPkgRaw = await provider.readFile('package.json');
          const sandboxPkg = JSON.parse(sandboxPkgRaw);
          sandboxPkg.overrides = { ...(sandboxPkg.overrides || {}), ...resolution.overridesApplied };
          await provider.writeFile('package.json', JSON.stringify(sandboxPkg, null, 2));
          conflictSummary = resolution.summary;
          console.log(`[Anchor CLI] ConflictResolver: ${resolution.summary}`);
        } else {
          // Conflicts detected but resolver had nothing to force — pass raw summary
          conflictSummary = `${dag.conflicts.length} version conflict(s) detected but could not be auto-resolved: ` +
            dag.conflicts.map(c => `${c.packageName} (${c.clashes.map(k => k.version).join(' vs ')})`).join('; ');
        }
      }
    } catch {
      // Lockfile errors are non-fatal; AI will work with what it has
    }
  }

  // W2: Use ErrorLocator to find the actual broken file(s) instead of hardcoding index.js
  const locator = new ErrorLocator();
  const locatedErrors = locator.locate(buildResult.stderr || buildResult.stdout, targetPath);

  // W2: Short-circuit on missing dependency — not a code fix
  const topMatch = locatedErrors[0];
  if (topMatch?.missingDependency) {
    console.log(`[Anchor CLI] Build failure is a missing dependency ("${topMatch.rawMessage}"), not a code defect. Skipping AI repair — run your package manager's install step instead.`);

    const reportData: ReportData = {
      repoName,
      success: false,
      attemptsCount: 0,
      exitCode: buildResult.exitCode,
      astDiffDerivedBullets: [`Missing dependency: ${topMatch.rawMessage}`],
      outboundConnections: [],
      secretsScrubbedCount: 0,
      tokenCount: 0,
      costEstimate: 0
    };
    console.log(generateReport(reportData));
    await provider.cleanup();
    return;
  }

  // W2: Use located file or fall back to the original existence check
  const targetFile = topMatch
    ? topMatch.filePath
    : locator.getFallbackTargetFile(targetPath);
  const oldContent = fs.existsSync(path.join(targetPath, targetFile)) 
    ? fs.readFileSync(path.join(targetPath, targetFile), 'utf8') 
    : '';

  let repairResult;
  let astBullets: string[] = [];

  if (buildResult.exitCode !== 0) {
    console.log(`[Anchor CLI] Build failed (exit code ${buildResult.exitCode}). Launching AI Repair Agent...`);
    const agent = new AiRepairAgent();
    repairResult = await agent.runRepairLoop(
      provider,
      targetFile,
      buildResult.stderr || buildResult.stdout,
      conflictSummary,
      'npm',
      ['run', 'build']
    );

    if (repairResult.success && repairResult.finalCode) {
      // Compute AST Diff
      const diffEngine = new ASTDiffEngine();
      try {
        const diffRes = await diffEngine.diff(targetFile, oldContent, repairResult.finalCode, process.cwd());
        astBullets = diffRes.changes;
      } catch (err: any) {
        astBullets = [`Applied AI repair fix to ${targetFile}: ${repairResult.explanation}`];
      }
    } else {
      astBullets = [`Repair failed: ${repairResult.explanation}`];
    }
  } else {
    astBullets = ['Existing repository build passes cleanly. No structural modifications required.'];
    repairResult = {
      success: true,
      attempts: [],
      totalCost: 0,
      totalTokens: 0,
      explanation: 'No repair needed'
    };
  }

  // Collect violations and secrets
  const violations = monitor.getViolations();
  const outboundCalls = violations.map(v => `${v.type}: ${v.target}`);

  const scrubber = new SecretScrubber();
  const scrubCheck = scrubber.scrub(oldContent);

  // W6: Multi-model consensus check
  let consensusNote: string | undefined;
  if (enableConsensus && repairResult.success && repairResult.finalCode) {
    const anthropicKey = process.env.ANTHROPIC_API_KEY;
    const geminiKey = process.env.GEMINI_API_KEY;

    if (anthropicKey && geminiKey) {
      // Determine which is the secondary provider
      const agent = new AiRepairAgent({ apiKey: 'unused' });
      const primaryIsAnthropic = !!anthropicKey; // primary auto-selects anthropic first
      const secondaryProvider = primaryIsAnthropic
        ? new GeminiLLMProvider(geminiKey)
        : new AnthropicLLMProvider(anthropicKey);

      const primaryPatch: RepairPatch = {
        filePath: targetFile,
        diff: repairResult.finalCode,
        explanation: repairResult.explanation
      };

      try {
        const consensus = await agent.checkConsensus(
          targetFile, oldContent,
          buildResult.stderr || buildResult.stdout,
          primaryPatch, secondaryProvider
        );

        consensusNote = consensus.agreement
          ? '✔ Both models agree on the fix'
          : `⚠ Models diverge — review carefully. ${consensus.divergenceNote || ''}`;
      } catch (err: any) {
        consensusNote = `⚠ Consensus check failed: ${err.message}`;
      }
    }
  }

  const reportData: ReportData = {
    repoName,
    success: repairResult.success,
    attemptsCount: repairResult.attempts.length || 1,
    exitCode: repairResult.success ? 0 : 1,
    astDiffDerivedBullets: astBullets,
    outboundConnections: outboundCalls,
    secretsScrubbedCount: scrubCheck.secretsCount,
    tokenCount: repairResult.totalTokens,
    costEstimate: repairResult.totalCost,
    confidence: repairResult.confidence,
    consensusNote
  };

  console.log(generateReport(reportData));

  // TTY User Decision loop
  if (repairResult.success && repairResult.finalCode) {
    let decision = await promptUserDecision();
    
    while (decision === 'd') {
      console.log('\n--- STRUCTURAL AST & CODE DIFF ---');
      console.log(`File: ${targetFile}`);
      console.log(`- Original Code:\n${oldContent}`);
      console.log(`+ Repaired Code:\n${repairResult.finalCode}`);
      console.log('-----------------------------------\n');
      console.log('[?] Press [Y] to apply, [N] to discard.');
      decision = await promptUserDecision();
    }

    if (decision === 'y') {
      console.log(`[Anchor CLI] Applying verified repair to host repository: ${targetPath}...`);
      fs.writeFileSync(path.join(targetPath, targetFile), repairResult.finalCode, 'utf8');
      console.log(`[Anchor CLI] Repair successfully applied to ${targetFile}!`);
    } else {
      console.log(`[Anchor CLI] Discarded repair. Host repository untouched.`);
    }
  }

  await provider.cleanup();
}

// Run parser if executed directly
if (require.main === module) {
  program.parse(process.argv);
}

export default program;
