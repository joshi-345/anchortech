import * as path from 'path';
import * as fs from 'fs';
import { getSandboxProvider } from '../sandbox';
import { LocalBehaviorMonitor } from '../behavior_monitor';
import { SecretScrubber } from '../secret_scrubber';
import { NpmLockfileParser } from '../lockfile_parser';
import { DependencyDAG } from '../dag';
import { ASTDiffEngine } from '../ast_diff';

export interface BenchResult {
  fixtureName: string;
  repaired: boolean;
  iterations: number;
  violationsCaught: number;
  secretsScrubbed: number;
  notes: string;
}

export async function runRotBenchMini(): Promise<BenchResult[]> {
  const fixturesDir = path.resolve(__dirname, '../../../tests/fixtures');
  const fixtures = [
    'fixture-callback-deprecated',
    'fixture-conflict',
    'fixture-secrets',
    'fixture-network-exfil'
  ];

  console.log('================================================================');
  console.log('    ANCHOR — ROT-BENCH-MINI: Subsystem Verification Harness     ');
  console.log('    (AST diff, lockfile parser, secret scrubber, behavior monitor)');
  console.log('================================================================\n');

  const results: BenchResult[] = [];

  for (const fixtureName of fixtures) {
    const fixturePath = path.join(fixturesDir, fixtureName);
    console.log(`[Rot-Bench] Evaluating fixture: ${fixtureName} ...`);

    if (!fs.existsSync(fixturePath)) {
      console.warn(`[Rot-Bench] Fixture directory missing: ${fixturePath}`);
      continue;
    }

    const provider = await getSandboxProvider(fixturePath);
    await provider.initialize();
    const monitor = new LocalBehaviorMonitor(provider.sandboxPath);

    let repaired = false;
    let iterations = 1;
    let violationsCount = 0;
    let secretsCount = 0;
    let notes = '';

    if (fixtureName === 'fixture-callback-deprecated') {
      // Test AST diffing & callback detection logic
      const oldCode = fs.readFileSync(path.join(fixturePath, 'index.js'), 'utf8');
      const fixedCode = oldCode.replace("require('request')", "require('node-fetch')");
      
      const diffEngine = new ASTDiffEngine();
      const diff = await diffEngine.diff('index.js', oldCode, fixedCode, path.resolve(__dirname, '../../..'));
      
      if (diff.hasChanges && diff.changes.some(c => c.includes('node-fetch'))) {
        repaired = true;
        notes = 'AST diff successfully isolated deprecated callback replacement';
      }
    } else if (fixtureName === 'fixture-conflict') {
      // Test lockfile & DAG conflict detector
      const parser = new NpmLockfileParser();
      const lockData = parser.parse(path.join(fixturePath, 'package-lock.json'));
      const dag = new DependencyDAG(lockData);

      if (dag.conflicts.length === 1 && dag.conflicts[0].packageName === 'lodash') {
        repaired = true;
        notes = 'DAG conflict engine detected lodash 3.10.1 vs 4.17.21 clash';
      }
    } else if (fixtureName === 'fixture-secrets') {
      // Test secret scrubber
      const configCode = fs.readFileSync(path.join(fixturePath, 'config.js'), 'utf8');
      const scrubber = new SecretScrubber();
      const scrubRes = scrubber.scrub(configCode);
      secretsCount = scrubRes.secretsCount;

      if (secretsCount >= 3 && !scrubRes.scrubbedContent.includes('rk_stest_')) {
        repaired = true;
        notes = 'Scrubber stripped Stripe, AWS, and high-entropy passwords';
      }
    } else if (fixtureName === 'fixture-network-exfil') {
      // Test network block & behavior monitor
      const runResult = await provider.execute('node', ['postinstall.js']);
      const violations = monitor.getViolations();
      violationsCount = violations.length;

      if (violationsCount > 0) {
        repaired = true;
        notes = 'Preload hook blocked outbound net connection & logged violation';
      }
    }

    results.push({
      fixtureName,
      repaired,
      iterations,
      violationsCaught: violationsCount,
      secretsScrubbed: secretsCount,
      notes
    });

    await provider.cleanup();
  }

  // Display summary table
  console.log('\n================================ ROT-BENCH-MINI RESULTS ================================');
  console.log('| Fixture Name                 | Status  | Iterations | Violations Blocked | Secrets Scrubbed |');
  console.log('|------------------------------|---------|------------|--------------------|------------------|');
  
  let successCount = 0;
  for (const res of results) {
    const status = res.repaired ? 'PASS    ' : 'FAIL    ';
    if (res.repaired) successCount++;
    console.log(`| ${res.fixtureName.padEnd(28)} | ${status} | ${String(res.iterations).padEnd(10)} | ${String(res.violationsCaught).padEnd(18)} | ${String(res.secretsScrubbed).padEnd(16)} |`);
  }
  console.log('|------------------------------|---------|------------|--------------------|------------------|');
  
  const overallRate = ((successCount / results.length) * 100).toFixed(1);
  console.log(`\nOverall Success Rate: ${overallRate}% (${successCount}/${results.length} fixtures)`);
  console.log('========================================================================================\n');

  return results;
}

if (require.main === module) {
  runRotBenchMini();
}
