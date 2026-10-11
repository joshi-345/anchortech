// TODO: port to Rust for the security-critical path

import { SandboxProvider } from '../sandbox';
import { SecretScrubber } from '../secret_scrubber';
import { applyPatch } from 'diff';
import { RepairMemory } from '../repair_memory';

export interface LLMRequest {
  prompt: string;
}

export interface LLMResponse {
  rawText: string;
  promptTokens: number;
  completionTokens: number;
  cost: number; // in USD
}

export interface LLMProvider {
  name: string;
  query(request: LLMRequest): Promise<LLMResponse>;
}

/**
 * Anthropic API Provider
 */
export class AnthropicLLMProvider implements LLMProvider {
  name = 'Anthropic (Claude)';
  private apiKey: string;
  private model: string;

  constructor(apiKey: string, model = 'claude-3-5-sonnet-20241022') {
    this.apiKey = apiKey;
    this.model = model;
  }

  async query(request: LLMRequest): Promise<LLMResponse> {
    const url = 'https://api.anthropic.com/v1/messages';
    const body = {
      model: this.model,
      max_tokens: 4000,
      messages: [{ role: 'user', content: request.prompt }]
    };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'x-api-key': this.apiKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Anthropic API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const rawText = data.content?.[0]?.text || '';
    
    // Exact or estimated tokens
    const promptTokens = data.usage?.input_tokens || Math.ceil(request.prompt.length / 4);
    const completionTokens = data.usage?.output_tokens || Math.ceil(rawText.length / 4);
    
    // Costs: $3.00/M input, $15.00/M output
    const cost = (promptTokens * 3.00 + completionTokens * 15.00) / 1000000;

    return { rawText, promptTokens, completionTokens, cost };
  }
}

/**
 * Google Gemini API Provider
 */
export class GeminiLLMProvider implements LLMProvider {
  name = 'Google Gemini';
  private apiKey: string;
  private model: string;

  constructor(apiKey: string, model = 'gemini-1.5-flash') {
    this.apiKey = apiKey;
    this.model = model;
  }

  async query(request: LLMRequest): Promise<LLMResponse> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${this.model}:generateContent?key=${this.apiKey}`;
    const body = {
      contents: [{
        parts: [{ text: request.prompt }]
      }],
      generationConfig: {
        responseMimeType: 'application/json'
      }
    };

    const response = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    });

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(`Gemini API error (${response.status}): ${errText}`);
    }

    const data: any = await response.json();
    const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || '';

    // Estimate tokens
    const promptTokens = Math.ceil(request.prompt.length / 4);
    const completionTokens = Math.ceil(rawText.length / 4);
    
    // Costs: $0.075/M input, $0.30/M output
    const cost = (promptTokens * 0.075 + completionTokens * 0.30) / 1000000;

    return { rawText, promptTokens, completionTokens, cost };
  }
}

export interface RepairAgentConfig {
  apiKey?: string;
  providerType?: 'anthropic' | 'gemini';
  modelName?: string;
}

export interface RepairAttempt {
  iteration: number;
  filePath: string;  // W2: tracks which file this attempt targeted
  fixedCode: string;
  explanation: string;
  compilePassed: boolean;
  stderr: string;
}

// W3: Patch-based repair output format
export interface RepairPatch {
  filePath: string;
  diff: string;        // unified diff format
  explanation: string;
}

export interface RepairResult {
  success: boolean;
  attempts: RepairAttempt[];
  totalCost: number;
  totalTokens: number;
  explanation: string;
  finalCode?: string;
  confidence?: import('../confidence').ConfidenceScore;  // W4: optional confidence score
}

export class AiRepairAgent {
  private provider: LLMProvider | null = null;
  private scrubber: SecretScrubber;

  constructor(config: RepairAgentConfig = {}) {
    this.scrubber = new SecretScrubber();

    // Auto-detect and configure LLM provider based on keys
    const anthropicKey = config.apiKey || process.env.ANTHROPIC_API_KEY;
    const geminiKey = config.apiKey || process.env.GEMINI_API_KEY;

    if (config.providerType === 'anthropic' && anthropicKey) {
      this.provider = new AnthropicLLMProvider(anthropicKey, config.modelName);
    } else if (config.providerType === 'gemini' && geminiKey) {
      this.provider = new GeminiLLMProvider(geminiKey, config.modelName);
    } else {
      // Auto-fallback chain
      if (anthropicKey) {
        this.provider = new AnthropicLLMProvider(anthropicKey, config.modelName);
      } else if (geminiKey) {
        this.provider = new GeminiLLMProvider(geminiKey, config.modelName);
      }
    }
  }

  async runRepairLoop(
    sandbox: SandboxProvider,
    filePath: string,
    initialStderr: string,
    conflictData = 'None',
    compileCommand = 'npm',
    compileArgs = ['run', 'build'],
    maxAttempts = 8,
    patchMode: 'diff' | 'full-file' = 'full-file'  // W3: default full-file for backward compat
  ): Promise<RepairResult> {
    if (!this.provider) {
      throw new Error('No LLM Provider configured. Please set ANTHROPIC_API_KEY or GEMINI_API_KEY in your environment/.env.');
    }

    console.log(`[AiRepairAgent] Starting repair loop using provider: ${this.provider.name} (patchMode: ${patchMode})`);
    
    let currentStderr = initialStderr;
    const attempts: RepairAttempt[] = [];
    let totalCost = 0;
    let totalTokens = 0;
    let success = false;
    let finalExplanation = '';

    // W7: Check repair memory for a previously-successful patch
    try {
      const memory = new RepairMemory(sandbox.workspacePath);
      const fileContent = await sandbox.readFile(filePath);
      const fileHash = RepairMemory.hashContent(fileContent);
      const errorSig = memory.normalizeErrorSignature(initialStderr);
      const cached = memory.lookup(fileHash, errorSig);

      if (cached) {
        console.log(`[AiRepairAgent] Found cached repair in memory (reused ${cached.timesReused} times). Applying...`);
        await sandbox.writeFile(filePath, cached.successfulPatch);
        const verifyResult = await sandbox.execute(compileCommand, compileArgs);

        if (verifyResult.exitCode === 0) {
          console.log(`[AiRepairAgent] Cached repair verified successfully — zero LLM calls!`);
          return {
            success: true,
            attempts: [{
              iteration: 0,
              filePath,
              fixedCode: cached.successfulPatch,
              explanation: 'Applied cached repair from memory',
              compilePassed: true,
              stderr: ''
            }],
            totalCost: 0,
            totalTokens: 0,
            explanation: 'Applied cached repair from memory (zero LLM calls)',
            finalCode: cached.successfulPatch
          };
        } else {
          console.log(`[AiRepairAgent] Cached repair no longer applies (code has changed). Falling through to LLM loop.`);
        }
      }
    } catch {
      // Memory lookup is best-effort — don't block the repair loop
    }

    for (let iteration = 1; iteration <= maxAttempts; iteration++) {
      console.log(`[AiRepairAgent] Iteration ${iteration}/${maxAttempts} ...`);

      // 1. Read current file content in the sandbox
      const fileContent = await sandbox.readFile(filePath);

      // 2. Format context for prompt
      const attemptHistory = attempts.map(a => 
        `Iteration ${a.iteration}: Suggested Change Explanation: "${a.explanation}". Result Stderr: "${a.stderr}"`
      ).join('\n');

      // W3: Build prompt with output format based on patchMode
      const outputFormatBlock = patchMode === 'diff'
        ? `<output_format>
Respond with ONLY a JSON object: {"file_path": "${filePath}", "diff": "unified diff string", "explanation": "one sentence explanation"}
The "diff" field must contain a valid unified diff that can be applied with the 'patch' utility.
No markdown fences, no preamble.
</output_format>`
        : `<output_format>
Respond with ONLY a JSON object: {"file_path": "${filePath}", "new_content": "string", "explanation": "one sentence explanation"}
No markdown fences, no preamble.
</output_format>`;

      const rawPrompt = `You are a precise code-repair assistant operating inside a sandboxed, verified repair loop.

<context>
Original error: ${currentStderr}
Dependency conflict (if any): ${conflictData}
File being fixed: ${filePath}
Current file content: ${fileContent}
Prior failed attempts this session: ${attemptHistory}
</context>

<constraints>
- Make the SMALLEST possible change that fixes the specific error shown. Do not refactor unrelated code.
- Do not change function signatures used elsewhere unless the error requires it.
- Do not invent APIs that don't exist in the stated library version.
</constraints>

${outputFormatBlock}`;

      // 3. ENFORCE SECURITY RULE: Scrub secret strings BEFORE sending payload to the API
      const scrubResult = this.scrubber.scrub(rawPrompt);
      if (scrubResult.secretsCount > 0) {
        console.log(`[Security Action] Scrubbed ${scrubResult.secretsCount} secret(s) from prompt payload before sending.`);
      }

      // 4. Query LLM
      const response = await this.provider.query({ prompt: scrubResult.scrubbedContent });
      totalCost += response.cost;
      totalTokens += (response.promptTokens + response.completionTokens);

      // 5. Parse response JSON safely
      let parsedResponse: any;
      try {
        parsedResponse = this.cleanAndParseJson(response.rawText);
      } catch (err: any) {
        console.warn(`[AiRepairAgent] Failed to parse JSON response: ${err.message}. Retrying query...`);
        currentStderr = `Failed to generate a valid JSON object matching format. Error: ${err.message}`;
        attempts.push({
          iteration,
          filePath,
          fixedCode: fileContent,
          explanation: 'Failed to output valid JSON formatting',
          compilePassed: false,
          stderr: currentStderr
        });
        continue;
      }

      const newContent = parsedResponse.new_content;
      const diffContent = parsedResponse.diff;
      const explanation = parsedResponse.explanation || 'Applied suggested corrections';

      // W3: Apply based on patchMode
      let resolvedContent: string;

      if (patchMode === 'diff') {
        // W3: Diff mode — apply unified diff patch
        if (typeof diffContent !== 'string' || diffContent.trim().length === 0) {
          currentStderr = `Model response missing valid "diff" string field.`;
          attempts.push({
            iteration,
            filePath,
            fixedCode: fileContent,
            explanation: 'Response failed shape validation (missing/empty diff)',
            compilePassed: false,
            stderr: currentStderr
          });
          continue;
        }

        const patched = applyPatch(fileContent, diffContent);
        if (patched === false) {
          currentStderr = `Unified diff patch failed to apply cleanly.`;
          attempts.push({
            iteration,
            filePath,
            fixedCode: fileContent,
            explanation: 'Diff patch failed to apply',
            compilePassed: false,
            stderr: currentStderr
          });
          continue;
        }
        resolvedContent = patched;
      } else {
        // Full-file mode (original behavior)
        // W1: Guard against malformed model output (missing/non-string/empty new_content)
        if (typeof newContent !== 'string' || newContent.trim().length === 0) {
          currentStderr = `Model response missing valid "new_content" string field.`;
          attempts.push({
            iteration,
            filePath,
            fixedCode: fileContent,
            explanation: 'Response failed shape validation (missing/empty new_content)',
            compilePassed: false,
            stderr: currentStderr
          });
          continue;
        }
        resolvedContent = newContent;
      }

      // 6. Apply fixed code directly in the sandbox's writable overlay
      await sandbox.writeFile(filePath, resolvedContent);

      // 7. Verify inside sandbox
      console.log(`[AiRepairAgent] Verifying build...`);
      const verifyResult = await sandbox.execute(compileCommand, compileArgs);

      const compilePassed = verifyResult.exitCode === 0;
      
      attempts.push({
        iteration,
        filePath,
        fixedCode: resolvedContent,
        explanation,
        compilePassed,
        stderr: verifyResult.stderr || verifyResult.stdout
      });

      if (compilePassed) {
        console.log(`[AiRepairAgent] Build succeeded on iteration ${iteration}!`);
        success = true;
        finalExplanation = explanation;
        break;
      } else {
        console.log(`[AiRepairAgent] Build failed. Stderr output size: ${verifyResult.stderr.length} bytes.`);
        currentStderr = verifyResult.stderr || verifyResult.stdout;
      }
    }

    return {
      success,
      attempts,
      totalCost,
      totalTokens,
      explanation: success ? finalExplanation : 'Failed to repair repository within retry limit',
      finalCode: success ? attempts[attempts.length - 1].fixedCode : undefined
    };
  }

  private cleanAndParseJson(text: string): any {
    let cleaned = text.trim();
    // Remove markdown code fences if present
    if (cleaned.startsWith('```')) {
      cleaned = cleaned.replace(/^```(json)?\n/, '').replace(/\n```$/, '');
    }
    return JSON.parse(cleaned.trim());
  }

  // W6: Multi-model consensus check
  async checkConsensus(
    filePath: string,
    fileContent: string,
    stderr: string,
    primaryPatch: RepairPatch,
    secondaryProvider: LLMProvider
  ): Promise<ConsensusResult> {
    console.log(`[AiRepairAgent] Checking consensus with secondary model: ${secondaryProvider.name}`);

    const prompt = `You are a precise code-repair assistant. Another model has proposed a fix for the following error.

<context>
Error: ${stderr}
File: ${filePath}
Current content: ${fileContent}
</context>

<constraints>
- Make the SMALLEST possible change that fixes the specific error shown.
- Do not refactor unrelated code.
</constraints>

<output_format>
Respond with ONLY a JSON object: {"file_path": "${filePath}", "diff": "unified diff string", "explanation": "one sentence explanation"}
No markdown fences, no preamble.
</output_format>`;

    // Scrub secrets from the consensus prompt too
    const scrubResult = this.scrubber.scrub(prompt);

    try {
      const response = await secondaryProvider.query({ prompt: scrubResult.scrubbedContent });

      let parsedResponse: any;
      try {
        parsedResponse = this.cleanAndParseJson(response.rawText);
      } catch {
        return {
          agreement: false,
          primaryPatch,
          divergenceNote: 'Secondary model returned unparseable response'
        };
      }

      const secondaryPatch: RepairPatch = {
        filePath: parsedResponse.file_path || filePath,
        diff: parsedResponse.diff || parsedResponse.new_content || '',
        explanation: parsedResponse.explanation || ''
      };

      // Compare: do both patches target the same lines?
      const agreement = this.patchesAgree(primaryPatch, secondaryPatch);

      return {
        agreement,
        primaryPatch,
        secondaryPatch,
        divergenceNote: agreement
          ? undefined
          : `Primary: "${primaryPatch.explanation}" vs Secondary: "${secondaryPatch.explanation}"`
      };
    } catch (err: any) {
      return {
        agreement: false,
        primaryPatch,
        divergenceNote: `Secondary model query failed: ${err.message}`
      };
    }
  }

  /**
   * Simple heuristic: patches agree if their explanations share at least one
   * significant word (>4 chars), or if both diffs touch the same line numbers.
   */
  private patchesAgree(a: RepairPatch, b: RepairPatch): boolean {
    // Extract significant words from explanations
    const wordsA = new Set(a.explanation.toLowerCase().split(/\s+/).filter(w => w.length > 4));
    const wordsB = new Set(b.explanation.toLowerCase().split(/\s+/).filter(w => w.length > 4));

    for (const word of wordsA) {
      if (wordsB.has(word)) {
        return true;
      }
    }

    // Also check if both diffs mention the same line markers
    const linesA = this.extractDiffLineNumbers(a.diff);
    const linesB = this.extractDiffLineNumbers(b.diff);

    if (linesA.length > 0 && linesB.length > 0) {
      for (const line of linesA) {
        if (linesB.includes(line)) return true;
      }
    }

    return false;
  }

  private extractDiffLineNumbers(diff: string): number[] {
    const lines: number[] = [];
    const hunkPattern = /@@\s*-(\d+)/g;
    let match;
    while ((match = hunkPattern.exec(diff)) !== null) {
      lines.push(parseInt(match[1], 10));
    }
    return lines;
  }
}

// W6: Consensus result from comparing two model patches
export interface ConsensusResult {
  agreement: boolean;
  primaryPatch: RepairPatch;
  secondaryPatch?: RepairPatch;
  divergenceNote?: string;
}
