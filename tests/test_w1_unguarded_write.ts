/**
 * W1 — Unguarded Write Guard Test
 *
 * Proves that malformed model output (missing/empty new_content) does NOT crash
 * the repair loop. Instead, it's recorded as a failed attempt and the loop continues.
 */
import * as assert from 'assert';
import * as path from 'path';

import { AiRepairAgent, LLMProvider, LLMResponse } from '../src/core/ai_repair_agent';
import { SandboxProvider, SandboxResult } from '../src/core/sandbox';

// ---------------------------------------------------------------------------
// Mock Sandbox: always fails the build
// ---------------------------------------------------------------------------
class AlwaysFailingSandbox implements SandboxProvider {
  workspacePath = path.resolve(__dirname, 'mock-workspace');
  sandboxPath = path.resolve(__dirname, 'mock-workspace', '.anchor-sandbox', 'test');

  async initialize(): Promise<void> {}
  async execute(): Promise<SandboxResult> {
    return { stdout: '', stderr: 'Error: build failed', exitCode: 1 };
  }
  async writeFile(_relativePath: string, _content: string): Promise<void> {}
  async readFile(): Promise<string> {
    return 'const x = 1;';
  }
  async cleanup(): Promise<void> {}
}

// ---------------------------------------------------------------------------
// Mock Sandbox: succeeds on first execute call after a write
// ---------------------------------------------------------------------------
class SucceedsOnValidWriteSandbox implements SandboxProvider {
  workspacePath = path.resolve(__dirname, 'mock-workspace');
  sandboxPath = path.resolve(__dirname, 'mock-workspace', '.anchor-sandbox', 'test');
  private writeCount = 0;

  async initialize(): Promise<void> {}
  async execute(): Promise<SandboxResult> {
    // Only pass if a real write happened (writeCount > 0)
    if (this.writeCount > 0) {
      return { stdout: 'Build successful', stderr: '', exitCode: 0 };
    }
    return { stdout: '', stderr: 'Error: build failed', exitCode: 1 };
  }
  async writeFile(_relativePath: string, _content: string): Promise<void> {
    this.writeCount++;
  }
  async readFile(): Promise<string> {
    return 'const broken = 1;';
  }
  async cleanup(): Promise<void> {}
}

// ---------------------------------------------------------------------------
// Test 1: Missing new_content key entirely
// ---------------------------------------------------------------------------
class MissingNewContentLLM implements LLMProvider {
  name = 'Missing new_content Mock';
  queryCount = 0;

  async query(): Promise<LLMResponse> {
    this.queryCount++;
    return {
      rawText: JSON.stringify({
        file_path: 'index.js',
        explanation: 'I tried to fix it'
        // new_content intentionally missing
      }),
      promptTokens: 500,
      completionTokens: 100,
      cost: 0.003
    };
  }
}

// ---------------------------------------------------------------------------
// Test 2: Whitespace-only new_content
// ---------------------------------------------------------------------------
class WhitespaceNewContentLLM implements LLMProvider {
  name = 'Whitespace new_content Mock';
  queryCount = 0;

  async query(): Promise<LLMResponse> {
    this.queryCount++;
    return {
      rawText: JSON.stringify({
        file_path: 'index.js',
        new_content: '   \n  \t  ',
        explanation: 'Whitespace only'
      }),
      promptTokens: 500,
      completionTokens: 100,
      cost: 0.003
    };
  }
}

// ---------------------------------------------------------------------------
// Test 3: Recovery — malformed attempt 1, valid fix attempt 2
// ---------------------------------------------------------------------------
class RecoveryLLM implements LLMProvider {
  name = 'Recovery Mock';
  queryCount = 0;

  async query(): Promise<LLMResponse> {
    this.queryCount++;
    if (this.queryCount === 1) {
      // First attempt: malformed (missing new_content)
      return {
        rawText: JSON.stringify({
          file_path: 'index.js',
          explanation: 'Bad attempt'
        }),
        promptTokens: 500,
        completionTokens: 100,
        cost: 0.003
      };
    }
    // Second attempt: valid fix
    return {
      rawText: JSON.stringify({
        file_path: 'index.js',
        new_content: 'const fixed = 2;',
        explanation: 'Fixed it properly'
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
  console.log('=== W1 — Unguarded Write Guard Tests ===\n');

  // Test 1: Missing new_content key — should NOT crash, should record failed attempts
  {
    console.log('Test 1: Missing new_content key does not crash the loop');
    const mockLLM = new MissingNewContentLLM();
    const agent = new AiRepairAgent({ providerType: 'anthropic', apiKey: 'fake' });
    (agent as any).provider = mockLLM;

    const result = await agent.runRepairLoop(
      new AlwaysFailingSandbox(),
      'index.js',
      'Error: some failure',
      'None', 'npm', ['run', 'build'], 3
    );

    assert.strictEqual(result.success, false, 'Should report failure');
    assert.strictEqual(result.attempts.length, 3, `Should have 3 attempts, got ${result.attempts.length}`);
    assert.strictEqual(mockLLM.queryCount, 3, `LLM called 3 times, got ${mockLLM.queryCount}`);

    for (const attempt of result.attempts) {
      assert.strictEqual(attempt.compilePassed, false, 'Each attempt should be failed');
      assert.ok(
        attempt.explanation.includes('shape validation') || attempt.stderr.includes('new_content'),
        'Attempt should mention the shape validation failure'
      );
    }
    console.log('  ✓ Loop survived 3 malformed responses without crashing');
    console.log('[PASS] Test 1: Missing new_content handled gracefully.\n');
  }

  // Test 2: Whitespace-only new_content — treated the same as missing
  {
    console.log('Test 2: Whitespace-only new_content treated as invalid');
    const mockLLM = new WhitespaceNewContentLLM();
    const agent = new AiRepairAgent({ providerType: 'anthropic', apiKey: 'fake' });
    (agent as any).provider = mockLLM;

    const result = await agent.runRepairLoop(
      new AlwaysFailingSandbox(),
      'index.js',
      'Error: some failure',
      'None', 'npm', ['run', 'build'], 2
    );

    assert.strictEqual(result.success, false, 'Should report failure');
    assert.strictEqual(result.attempts.length, 2, `Should have 2 attempts, got ${result.attempts.length}`);
    for (const attempt of result.attempts) {
      assert.ok(attempt.explanation.includes('shape validation'), 'Should flag shape validation');
    }
    console.log('  ✓ Whitespace-only new_content correctly rejected');
    console.log('[PASS] Test 2: Whitespace-only new_content handled.\n');
  }

  // Test 3: Recovery — malformed attempt 1, valid fix attempt 2
  {
    console.log('Test 3: Recovery from malformed attempt 1 to valid fix on attempt 2');
    const mockLLM = new RecoveryLLM();
    const agent = new AiRepairAgent({ providerType: 'anthropic', apiKey: 'fake' });
    (agent as any).provider = mockLLM;

    const result = await agent.runRepairLoop(
      new SucceedsOnValidWriteSandbox(),
      'index.js',
      'Error: some failure',
      'None', 'npm', ['run', 'build'], 8
    );

    assert.strictEqual(result.success, true, 'Should succeed on attempt 2');
    assert.strictEqual(result.attempts.length, 2, `Should have 2 attempts, got ${result.attempts.length}`);
    assert.strictEqual(mockLLM.queryCount, 2, `LLM called twice, got ${mockLLM.queryCount}`);

    // First attempt failed (shape validation)
    assert.strictEqual(result.attempts[0].compilePassed, false, 'Attempt 1 should fail');
    assert.ok(result.attempts[0].explanation.includes('shape validation'), 'Attempt 1 should be shape validation');

    // Second attempt succeeded
    assert.strictEqual(result.attempts[1].compilePassed, true, 'Attempt 2 should pass');
    assert.strictEqual(result.finalCode, 'const fixed = 2;', 'finalCode should be the valid fix');

    console.log('  ✓ Recovered from malformed attempt 1, succeeded on attempt 2');
    console.log('  ✓ finalCode correctly set to the valid fix');
    console.log('[PASS] Test 3: Recovery after malformed response verified.\n');
  }

  console.log('=== ALL W1 UNGUARDED WRITE GUARD TESTS PASSED ===');
}

runTests().catch((err) => {
  console.error(`\n[FAIL] ${err.message}`);
  process.exit(1);
});
