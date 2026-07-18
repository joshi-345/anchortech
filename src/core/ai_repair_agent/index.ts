// TODO: port to Rust for the security-critical path

import { SandboxProvider } from '../sandbox';
import { SecretScrubber } from '../secret_scrubber';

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
  fixedCode: string;
  explanation: string;
  compilePassed: boolean;
  stderr: string;
}

export interface RepairResult {
  success: boolean;
  attempts: RepairAttempt[];
  totalCost: number;
  totalTokens: number;
  explanation: string;
  finalCode?: string;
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
    maxAttempts = 8
  ): Promise<RepairResult> {
    if (!this.provider) {
      throw new Error('No LLM Provider configured. Please set ANTHROPIC_API_KEY or GEMINI_API_KEY in your environment/.env.');
    }

    console.log(`[AiRepairAgent] Starting repair loop using provider: ${this.provider.name}`);
    
    let currentStderr = initialStderr;
    const attempts: RepairAttempt[] = [];
    let totalCost = 0;
    let totalTokens = 0;
    let success = false;
    let finalExplanation = '';

    for (let iteration = 1; iteration <= maxAttempts; iteration++) {
      console.log(`[AiRepairAgent] Iteration ${iteration}/${maxAttempts} ...`);

      // 1. Read current file content in the sandbox
      const fileContent = await sandbox.readFile(filePath);

      // 2. Format context for prompt
      const attemptHistory = attempts.map(a => 
        `Iteration ${a.iteration}: Suggested Change Explanation: "${a.explanation}". Result Stderr: "${a.stderr}"`
      ).join('\n');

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

<output_format>
Respond with ONLY a JSON object: {"file_path": "${filePath}", "new_content": "string", "explanation": "one sentence explanation"}
No markdown fences, no preamble.
</output_format>`;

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
          fixedCode: fileContent,
          explanation: 'Failed to output valid JSON formatting',
          compilePassed: false,
          stderr: currentStderr
        });
        continue;
      }

      const newContent = parsedResponse.new_content;
      const explanation = parsedResponse.explanation || 'Applied suggested corrections';

      // 6. Apply fixed code directly in the sandbox's writable overlay
      await sandbox.writeFile(filePath, newContent);

      // 7. Verify inside sandbox
      console.log(`[AiRepairAgent] Verifying build...`);
      const verifyResult = await sandbox.execute(compileCommand, compileArgs);

      const compilePassed = verifyResult.exitCode === 0;
      
      attempts.push({
        iteration,
        fixedCode: newContent,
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
}
