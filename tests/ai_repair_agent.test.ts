/**
 * AI Repair Agent — Iteration Cap Test
 * 
 * Proves the repair loop hard-stops at maxAttempts (8) when given an unfixable file,
 * rather than running forever or crashing.
 */
import * as assert from 'assert';
import * as path from 'path';

// We need to import concrete types from the agent module
import { AiRepairAgent, LLMProvider, LLMResponse } from '../src/core/ai_repair_agent';
import { SandboxProvider, SandboxResult } from '../src/core/sandbox';

// ---------------------------------------------------------------------------
// Mock Sandbox: always fails the build with a realistic error
// ---------------------------------------------------------------------------
class AlwaysFailingSandbox implements SandboxProvider {
  workspacePath = path.resolve(__dirname, 'mock-workspace');
  sandboxPath = path.resolve(__dirname, 'mock-workspace', '.anchor-sandbox', 'test');

  async initialize(): Promise<void> {}

  async execute(_command: string, _args: string[]): Promise<SandboxResult> {
    return {
      stdout: '',
      stderr: 'Error: Cannot find module \'nonexistent-package\'\n    at Function.Module._resolveFilename (node:internal/modules/cjs/loader:1048:15)',
      exitCode: 1
    };
  }

  async writeFile(_relativePath: string, _content: string): Promise<void> {}

  async readFile(_relativePath: string): Promise<string> {
    return 'const broken = require("nonexistent-package");\nmodule.exports = broken;';
  }

  async cleanup(): Promise<void> {}
}

// ---------------------------------------------------------------------------
// Mock LLM Provider: always returns syntactically valid but functionally
// useless code — the sandbox will still fail.
// ---------------------------------------------------------------------------
class CountingMockLLM implements LLMProvider {
  name = 'Counting Mock LLM';
  queryCount = 0;

  async query(): Promise<LLMResponse> {
    this.queryCount++;
    return {
      rawText: JSON.stringify({
        file_path: 'index.js',
        new_content: `// attempt ${this.queryCount}\nconst broken = require("nonexistent-package");\nmodule.exports = broken;`,
        explanation: `Attempt ${this.queryCount}: tried to fix the import.`
      }),
      promptTokens: 500,
      completionTokens: 100,
      cost: 0.003
    };
  }
}

// ---------------------------------------------------------------------------
// Test runner
// ---------------------------------------------------------------------------
async function runTests() {
  console.log('=== AI Repair Agent — Iteration Cap Tests ===\n');

  // -----------------------------------------------------------------------
  // Test 1: Hard cap of 8 iterations on unfixable code
  // -----------------------------------------------------------------------
  console.log('Test 1: MUST enforce the 8-iteration hard cap on unfixable code');

  const mockLLM = new CountingMockLLM();
  const sandbox = new AlwaysFailingSandbox();

  // Construct agent with no env keys — we'll inject the mock provider directly
  const agent = new AiRepairAgent({ providerType: 'anthropic', apiKey: 'fake-for-construction' });

  // Inject mock LLM provider (bypass private field for test)
  (agent as any).provider = mockLLM;

  const result = await agent.runRepairLoop(
    sandbox,
    'index.js',
    'Error: Cannot find module \'nonexistent-package\'',
    'None',
    'npm',
    ['run', 'build'],
    8  // explicit maxAttempts
  );

  // Assertion 1: Loop must report failure
  assert.strictEqual(result.success, false, 'Should report failure for unfixable code');
  console.log('  ✓ result.success === false');

  // Assertion 2: Exactly 8 attempts, no more, no less
  assert.strictEqual(result.attempts.length, 8, `MUST stop at exactly 8 attempts, got ${result.attempts.length}`);
  console.log('  ✓ result.attempts.length === 8');

  // Assertion 3: LLM was called exactly 8 times
  assert.strictEqual(mockLLM.queryCount, 8, `MUST call LLM exactly 8 times, got ${mockLLM.queryCount}`);
  console.log('  ✓ mockLLM.queryCount === 8');

  // Assertion 4: Every attempt must be marked as failed
  for (let i = 0; i < result.attempts.length; i++) {
    assert.strictEqual(result.attempts[i].compilePassed, false, `Attempt ${i + 1} should have compilePassed === false`);
  }
  console.log('  ✓ All 8 attempts have compilePassed === false');

  // Assertion 5: Cost and tokens are accumulated correctly
  assert.strictEqual(result.totalTokens, 8 * (500 + 100), `Total tokens should be ${8 * 600}, got ${result.totalTokens}`);
  console.log(`  ✓ result.totalTokens === ${8 * 600}`);

  const expectedCost = 8 * 0.003;
  assert.ok(Math.abs(result.totalCost - expectedCost) < 0.0001, `Total cost should be ~${expectedCost}, got ${result.totalCost}`);
  console.log(`  ✓ result.totalCost ≈ ${expectedCost}`);

  // Assertion 6: No final code on failure
  assert.strictEqual(result.finalCode, undefined, 'finalCode should be undefined on failure');
  console.log('  ✓ result.finalCode === undefined');

  console.log('\n[PASS] Test 1: 8-iteration hard cap enforced correctly.\n');

  // -----------------------------------------------------------------------
  // Test 2: Loop with smaller cap (3) — proves cap is parameterized
  // -----------------------------------------------------------------------
  console.log('Test 2: Loop respects a custom maxAttempts = 3');

  const mockLLM2 = new CountingMockLLM();
  const agent2 = new AiRepairAgent({ providerType: 'anthropic', apiKey: 'fake-for-construction' });
  (agent2 as any).provider = mockLLM2;

  const result2 = await agent2.runRepairLoop(
    new AlwaysFailingSandbox(),
    'index.js',
    'Error: some build failure',
    'None',
    'npm',
    ['run', 'build'],
    3  // custom cap
  );

  assert.strictEqual(result2.success, false, 'Should report failure');
  assert.strictEqual(result2.attempts.length, 3, `MUST stop at exactly 3 attempts, got ${result2.attempts.length}`);
  assert.strictEqual(mockLLM2.queryCount, 3, `MUST call LLM exactly 3 times, got ${mockLLM2.queryCount}`);
  console.log('  ✓ Custom cap of 3 enforced correctly');

  console.log('\n[PASS] Test 2: Custom maxAttempts cap enforced.\n');

  // -----------------------------------------------------------------------
  // Test 3: Early exit on success (loop doesn't always run to cap)
  // -----------------------------------------------------------------------
  console.log('Test 3: Loop exits early when build succeeds');

  class SucceedsOnThirdTrySandbox implements SandboxProvider {
    workspacePath = '/mock';
    sandboxPath = '/mock';
    private executeCount = 0;
    async initialize() {}
    async execute(): Promise<SandboxResult> {
      this.executeCount++;
      // First 2 calls: fail. Third call: succeed.
      if (this.executeCount >= 3) {
        return { stdout: 'Build successful', stderr: '', exitCode: 0 };
      }
      return { stdout: '', stderr: 'SyntaxError: Unexpected token', exitCode: 1 };
    }
    async writeFile() {}
    async readFile() { return 'const x = 1;'; }
    async cleanup() {}
  }

  const mockLLM3 = new CountingMockLLM();
  const agent3 = new AiRepairAgent({ providerType: 'anthropic', apiKey: 'fake-for-construction' });
  (agent3 as any).provider = mockLLM3;

  const result3 = await agent3.runRepairLoop(
    new SucceedsOnThirdTrySandbox(),
    'index.js',
    'SyntaxError: Unexpected token',
    'None',
    'npm',
    ['run', 'build'],
    8
  );

  assert.strictEqual(result3.success, true, 'Should report success');
  assert.strictEqual(result3.attempts.length, 3, `Should stop at attempt 3 (success), got ${result3.attempts.length}`);
  assert.strictEqual(mockLLM3.queryCount, 3, `Should call LLM 3 times, got ${mockLLM3.queryCount}`);
  assert.strictEqual(result3.attempts[2].compilePassed, true, 'Third attempt should pass');
  assert.ok(result3.finalCode !== undefined, 'finalCode should be defined on success');
  console.log('  ✓ Loop exited early at attempt 3 with success');

  console.log('\n[PASS] Test 3: Early exit on success verified.\n');

  console.log('=== ALL AI REPAIR AGENT TESTS PASSED ===');
}

runTests().catch((err) => {
  console.error(`\n[FAIL] ${err.message}`);
  process.exit(1);
});
