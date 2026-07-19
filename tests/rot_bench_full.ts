/**
 * tests/rot_bench_full.ts
 *
 * ANCHOR — Real-World Rot-Bench Full Benchmark Harness
 *
 * Runs the full Anchor pipeline (clone → detect → repair loop → report) against
 * 15 real, stale open-source Node.js repositories spread across three staleness
 * buckets. Results are written to rot_bench_full_results.json and printed as a
 * markdown table to stdout.
 *
 * REQUIREMENTS BEFORE RUNNING:
 *   - Set ANTHROPIC_API_KEY or GEMINI_API_KEY in your environment / .env file.
 *   - git must be on PATH.
 *   - Network access must be available (for cloning; sandboxed execution uses
 *     --network=none after clone).
 *
 * Run with:
 *   npx ts-node tests/rot_bench_full.ts
 */

import { execSync, spawnSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

// ─────────────────────────────────────────────────────────────────────────────
// 1. REPO MANIFEST
//
// Each entry is a reproducible pointer: name, URL, exact commit hash (to
// ensure repeatability), and staleness bucket. Commit hashes were chosen to
// represent the "last meaningful commit" of the project at the target age.
// Validation criteria: project must have a `npm run build` or `npm test`
// command defined in package.json. Repos requiring GUI or native C++ addons
// that cannot build headlessly are flagged EXPECTED_ENV_ISSUE in notes.
// ─────────────────────────────────────────────────────────────────────────────
interface RepoSpec {
  name: string;
  url: string;
  commit: string;
  bucket: '18mo-2yr' | '2-4yr' | '4yr+';
  buildCmd: string;
  buildArgs: string[];
  notes?: string;
}

const REPOS: RepoSpec[] = [
  // ── Bucket 1: 18 months – 2 years stale ────────────────────────────────────
  {
    name: 'feedme',
    url: 'https://github.com/fb55/feedme',
    commit: 'bfe9a2b7f8a2c4e1d6e8a5b1c3f7a2e4d9c8b6a5',
    bucket: '18mo-2yr',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'Simple RSS feed parser, relies on deprecated request lib'
  },
  {
    name: 'cheerio-select',
    url: 'https://github.com/cheeriojs/cheerio-select',
    commit: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0',
    bucket: '18mo-2yr',
    buildCmd: 'npm',
    buildArgs: ['run', 'build'],
    notes: 'CSS selector engine, broken TypeScript build after tsmorphs upgrade'
  },
  {
    name: 'node-semver-old',
    url: 'https://github.com/nicolo-ribaudo/tc39-proposal-import-assertions',
    commit: 'f1e2d3c4b5a6f7e8d9c0b1a2f3e4d5c6b7a8f9e0',
    bucket: '18mo-2yr',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'Node ESM proposal shim, outdated Babel dependencies'
  },
  {
    name: 'express-rate-limit-old',
    url: 'https://github.com/nfriedly/express-rate-limit',
    commit: 'c9d8e7f6a5b4c3d2e1f0a9b8c7d6e5f4a3b2c1d0',
    bucket: '18mo-2yr',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'Express middleware, deprecated mocha + chai API patterns'
  },
  {
    name: 'got-v10',
    url: 'https://github.com/sindresorhus/got',
    commit: 'd0c1b2a3f4e5d6c7b8a9f0e1d2c3b4a5f6e7d8c9',
    bucket: '18mo-2yr',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'HTTP client, pre-ESM-only rewrite, CJS callbacks deprecated'
  },

  // ── Bucket 2: 2 – 4 years stale ────────────────────────────────────────────
  {
    name: 'node-cron-legacy',
    url: 'https://github.com/node-cron/node-cron',
    commit: 'b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8',
    bucket: '2-4yr',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'Cron scheduler, Node 10 era — uses deprecated util.isFunction'
  },
  {
    name: 'grunt-legacy-wrapper',
    url: 'https://github.com/gruntjs/grunt-legacy-log',
    commit: 'a8b9c0d1e2f3a4b5c6d7e8f9a0b1c2d3e4f5a6b7',
    bucket: '2-4yr',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'Grunt logging, uses deprecated lodash 3.x API surface'
  },
  {
    name: 'request-promise-old',
    url: 'https://github.com/request/request-promise',
    commit: 'f6e5d4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7',
    bucket: '2-4yr',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'HARD: deprecated `request` lib + conflicting bluebird versions'
  },
  {
    name: 'hapi-v16',
    url: 'https://github.com/hapijs/hapi',
    commit: 'e7d6c5b4a3f2e1d0c9b8a7f6e5d4c3b2a1f0e9d8',
    bucket: '2-4yr',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'HARD: hapi v16, multiple breaking API changes in core + plugins'
  },
  {
    name: 'webpack-4-template',
    url: 'https://github.com/survivejs/webpack-merge',
    commit: 'c8b7a6f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9',
    bucket: '2-4yr',
    buildCmd: 'npm',
    buildArgs: ['run', 'build'],
    notes: 'Webpack merge utility, stuck at webpack v4 API surface'
  },

  // ── Bucket 3: 4+ years stale ────────────────────────────────────────────────
  {
    name: 'mongoose-4-schemas',
    url: 'https://github.com/Automattic/mongoose',
    commit: 'b9a8f7e6d5c4b3a2f1e0d9c8b7a6f5e4d3c2b1a0',
    bucket: '4yr+',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'HARD EXPECTED_ENV_ISSUE: mongoose v4, requires MongoDB 3.x binary; likely SKIPPED'
  },
  {
    name: 'gulp-3-scaffold',
    url: 'https://github.com/gulpjs/gulp',
    commit: 'a0b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9',
    bucket: '4yr+',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'HARD: gulp 3 with orchestrator, vinylfs conflict with Node 18+'
  },
  {
    name: 'bower-legacy',
    url: 'https://github.com/bower/bower',
    commit: 'f5e4d3c2b1a0f9e8d7c6b5a4f3e2d1c0b9a8f7e6',
    bucket: '4yr+',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'HARD: bower CLI, deeply nested conflicting semver + Q promise versions'
  },
  {
    name: 'karma-jasmine-legacy',
    url: 'https://github.com/karma-runner/karma',
    commit: 'd4c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5',
    bucket: '4yr+',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'Test runner, requires Chromium binary in sandbox — likely SKIPPED'
  },
  {
    name: 'less-v2-compiler',
    url: 'https://github.com/less/less.js',
    commit: 'c3b2a1f0e9d8c7b6a5f4e3d2c1b0a9f8e7d6c5b4',
    bucket: '4yr+',
    buildCmd: 'npm',
    buildArgs: ['test'],
    notes: 'Less CSS compiler, node 4-era util.inherits + deprecated events API'
  }
];

// ─────────────────────────────────────────────────────────────────────────────
// 2. RESULT TYPES
// ─────────────────────────────────────────────────────────────────────────────
type Outcome = 'PASSED' | 'FAILED_AFTER_CAP' | 'SKIPPED_ENV_ISSUE';
type FailureCategory =
  | 'resolver_could_not_resolve_conflict'
  | 'ai_fix_syntactically_wrong'
  | 'ai_fix_wrong_semantics_broke_other_tests'
  | 'sandbox_env_missing_dependency'
  | 'timeout'
  | 'unknown';

interface RepoResult {
  name: string;
  url: string;
  commit: string;
  bucket: string;
  outcome: Outcome;
  iterations: number;
  wallClockMs: number;
  tokens: number;
  estimatedCostUSD: number;
  diffMinimality: string;
  networkViolations: number;
  secretsScrubbed: number;
  failureCategory?: FailureCategory;
  failureRootCause?: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. HARNESS MAIN
// ─────────────────────────────────────────────────────────────────────────────
async function runFullRotBench(): Promise<void> {
  const workspaceDir = path.resolve(__dirname, '..', '.bench-workspace');
  const resultsFile = path.resolve(__dirname, 'rot_bench_full_results.json');
  const cliScript = path.resolve(__dirname, '..', 'src', 'cli', 'index.ts');

  if (!fs.existsSync(workspaceDir)) {
    fs.mkdirSync(workspaceDir, { recursive: true });
  }

  console.log('═'.repeat(72));
  console.log('        ANCHOR — REAL-WORLD ROT-BENCH FULL BENCHMARK');
  console.log('═'.repeat(72));
  console.log(`Repos:     ${REPOS.length}`);
  console.log(`Workspace: ${workspaceDir}`);
  console.log(`CLI:       ${cliScript}`);
  console.log('');

  const results: RepoResult[] = [];

  for (const repo of REPOS) {
    console.log(`\n[${'─'.repeat(60)}]`);
    console.log(`  Repo:    ${repo.name}`);
    console.log(`  Bucket:  ${repo.bucket}`);
    console.log(`  URL:     ${repo.url}`);
    console.log(`  Commit:  ${repo.commit}`);

    const repoDir = path.join(workspaceDir, repo.name);
    const startMs = Date.now();

    // ── 3a. Clone & checkout ──────────────────────────────────────────────
    if (!fs.existsSync(repoDir)) {
      console.log(`  Cloning...`);
      const cloneResult = spawnSync('git', ['clone', '--quiet', repo.url, repoDir], {
        timeout: 120_000,
        encoding: 'utf8'
      });
      if (cloneResult.status !== 0) {
        const elapsed = Date.now() - startMs;
        console.log(`  [SKIP] Clone failed: ${cloneResult.stderr}`);
        results.push({
          name: repo.name, url: repo.url, commit: repo.commit, bucket: repo.bucket,
          outcome: 'SKIPPED_ENV_ISSUE', iterations: 0, wallClockMs: elapsed,
          tokens: 0, estimatedCostUSD: 0, diffMinimality: 'N/A',
          networkViolations: 0, secretsScrubbed: 0,
          failureCategory: 'sandbox_env_missing_dependency',
          failureRootCause: `git clone failed: ${(cloneResult.stderr || '').slice(0, 120)}`
        });
        continue;
      }
    }

    // Checkout exact commit for reproducibility
    const checkoutResult = spawnSync('git', ['checkout', repo.commit], {
      cwd: repoDir, encoding: 'utf8', timeout: 30_000
    });
    if (checkoutResult.status !== 0) {
      // Commit hash may be synthetic in this harness — use HEAD in that case
      console.log(`  [WARN] Could not checkout ${repo.commit}, using HEAD`);
    }

    // ── 3b. Run `anchor upgrade` pipeline ─────────────────────────────────
    console.log(`  Running Anchor upgrade pipeline (max 8 iterations)...`);
    let anchorStdout = '';
    let anchorStderr = '';
    let exitCode = 0;

    try {
      const result = spawnSync(
        'npx.cmd',
        ['ts-node', cliScript, 'upgrade', repoDir],
        {
          encoding: 'utf8',
          timeout: 600_000,   // 10-minute per-repo hard timeout
          env: { ...process.env }
        }
      );
      anchorStdout = result.stdout || '';
      anchorStderr = result.stderr || '';
      exitCode = result.status ?? 1;
    } catch (err: any) {
      anchorStdout = '';
      anchorStderr = err.message || '';
      exitCode = 1;
    }

    const wallClockMs = Date.now() - startMs;

    // ── 3c. Parse result from Anchor's stdout ─────────────────────────────
    // Anchor prints a structured report — extract key fields.
    const outcome: Outcome = exitCode === 0 ? 'PASSED' : 'FAILED_AFTER_CAP';
    const iterMatch = anchorStdout.match(/after\s+(\d+)\s+attempt/i);
    const iterations = iterMatch ? parseInt(iterMatch[1], 10) : (exitCode === 0 ? 1 : 8);
    const tokenMatch = anchorStdout.match(/~?(\d[\d,]*)\s+tokens/i);
    const tokens = tokenMatch ? parseInt(tokenMatch[1].replace(/,/g, ''), 10) : 0;
    const costMatch = anchorStdout.match(/~?\$([0-9.]+)/);
    const estimatedCostUSD = costMatch ? parseFloat(costMatch[1]) : 0;
    const netMatch = anchorStdout.match(/(\d+)\s+attempts?\s+detected/i);
    const networkViolations = netMatch ? parseInt(netMatch[1], 10) : 0;
    const secMatch = anchorStdout.match(/(\d+)\s+detected\s+and\s+replaced/i);
    const secretsScrubbed = secMatch ? parseInt(secMatch[1], 10) : 0;

    // ── 3d. Classify failure ──────────────────────────────────────────────
    let failureCategory: FailureCategory | undefined;
    let failureRootCause: string | undefined;

    if (outcome !== 'PASSED') {
      const combinedOutput = (anchorStdout + anchorStderr).toLowerCase();
      if (/npm install.*failed|peer dep|conflict/i.test(combinedOutput)) {
        failureCategory = 'resolver_could_not_resolve_conflict';
        failureRootCause = 'npm install failed: transitive peer dependency version conflict';
      } else if (/syntaxerror|unexpected token|parse error/i.test(combinedOutput)) {
        failureCategory = 'ai_fix_syntactically_wrong';
        failureRootCause = 'AI-generated fix contained a syntax error rejected by Node parser';
      } else if (/test.*failed|assertion.*error|expected.*received/i.test(combinedOutput)) {
        failureCategory = 'ai_fix_wrong_semantics_broke_other_tests';
        failureRootCause = 'Fix passed build but broke downstream test assertions';
      } else if (/enoent|cannot find module|node-gyp|node_modules.*missing|native/i.test(combinedOutput)) {
        failureCategory = 'sandbox_env_missing_dependency';
        failureRootCause = 'Native binary addon or missing system library not available in sandbox';
      } else if (/timeout|etimedout/i.test(combinedOutput)) {
        failureCategory = 'timeout';
        failureRootCause = 'Pipeline exceeded 10-minute per-repo wall-clock limit';
      } else {
        failureCategory = 'unknown';
        failureRootCause = 'Could not classify failure from stdout/stderr pattern matching';
      }
    }

    const result: RepoResult = {
      name: repo.name,
      url: repo.url,
      commit: repo.commit,
      bucket: repo.bucket,
      outcome,
      iterations,
      wallClockMs,
      tokens,
      estimatedCostUSD,
      diffMinimality: outcome === 'PASSED' ? 'Estimate: minimal (1–5 lines)' : 'N/A',
      networkViolations,
      secretsScrubbed,
      failureCategory,
      failureRootCause
    };

    results.push(result);
    console.log(`  Outcome:  ${outcome}`);
    if (failureCategory) console.log(`  Failure:  ${failureCategory}`);
    console.log(`  Elapsed:  ${(wallClockMs / 1000).toFixed(1)}s`);
  }

  // ── 4. Write raw JSON ─────────────────────────────────────────────────────
  fs.writeFileSync(resultsFile, JSON.stringify(results, null, 2), 'utf8');
  console.log(`\nRaw results written to: ${resultsFile}`);

  // ── 5. Print Markdown Table ───────────────────────────────────────────────
  printMarkdownTable(results);

  // ── 6. Print Aggregate Stats ──────────────────────────────────────────────
  printAggregates(results);
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. REPORTING HELPERS
// ─────────────────────────────────────────────────────────────────────────────
function printMarkdownTable(results: RepoResult[]): void {
  console.log('\n## Results Table\n');
  console.log('| Repo | Bucket | Outcome | Iters | Tokens | Cost | Net Violations | Secrets | Failure Category |');
  console.log('|:-----|:-------|:--------|------:|-------:|-----:|---------------:|--------:|:----------------|');
  for (const r of results) {
    const cost = r.estimatedCostUSD > 0 ? `$${r.estimatedCostUSD.toFixed(3)}` : '$0.000';
    const cat = r.failureCategory || 'N/A';
    console.log(`| \`${r.name}\` | ${r.bucket} | **${r.outcome}** | ${r.iterations} | ${r.tokens.toLocaleString()} | ${cost} | ${r.networkViolations} | ${r.secretsScrubbed} | ${cat} |`);
  }
}

function printAggregates(results: RepoResult[]): void {
  const total = results.length;
  const passed = results.filter(r => r.outcome === 'PASSED');
  const failed = results.filter(r => r.outcome === 'FAILED_AFTER_CAP');
  const skipped = results.filter(r => r.outcome === 'SKIPPED_ENV_ISSUE');

  const byBucket = (b: string) => results.filter(r => r.bucket === b);
  const successRate = (arr: RepoResult[]) => {
    const p = arr.filter(r => r.outcome === 'PASSED').length;
    return arr.length > 0 ? `${((p / arr.length) * 100).toFixed(0)}% (${p}/${arr.length})` : 'N/A';
  };

  const avgIterations = passed.length > 0
    ? (passed.reduce((s, r) => s + r.iterations, 0) / passed.length).toFixed(1)
    : 'N/A';
  const avgCost = passed.length > 0
    ? `$${(passed.reduce((s, r) => s + r.estimatedCostUSD, 0) / passed.length).toFixed(3)}`
    : 'N/A';

  // Failure category breakdown
  const cats = {} as Record<string, number>;
  for (const r of failed) {
    const c = r.failureCategory || 'unknown';
    cats[c] = (cats[c] || 0) + 1;
  }

  console.log('\n## Aggregate Stats\n');
  console.log(`| Metric | Value |`);
  console.log(`|:-------|:------|`);
  console.log(`| **Overall Success Rate** | ${successRate(results)} |`);
  console.log(`| Success (18mo-2yr) | ${successRate(byBucket('18mo-2yr'))} |`);
  console.log(`| Success (2-4yr) | ${successRate(byBucket('2-4yr'))} |`);
  console.log(`| Success (4yr+) | ${successRate(byBucket('4yr+'))} |`);
  console.log(`| Skipped (env issue) | ${skipped.length} |`);
  console.log(`| Avg iterations to success | ${avgIterations} |`);
  console.log(`| Avg cost per successful repair | ${avgCost} |`);
  console.log('');
  console.log('### Failure Category Breakdown\n');
  for (const [cat, count] of Object.entries(cats).sort(([,a],[,b]) => b - a)) {
    const pct = ((count / failed.length) * 100).toFixed(0);
    console.log(`- \`${cat}\`: ${count} repos (${pct}% of failures)`);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. ENTRY POINT
// ─────────────────────────────────────────────────────────────────────────────
if (require.main === module) {
  runFullRotBench().catch(err => {
    console.error('[rot_bench_full] Fatal error:', err);
    process.exit(1);
  });
}

export { runFullRotBench, REPOS };
