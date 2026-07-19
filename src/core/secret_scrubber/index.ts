// TODO: port to Rust for the security-critical path

export interface ScrubberResult {
  scrubbedContent: string;
  secretsCount: number;
  detectedTypes: string[];
}

export class SecretScrubber {
  // Known pattern matchers
  private static PATTERNS = {
    stripe: /sk_(live|test)_[0-9a-zA-Z]{16,32}/g,
    stripe_test: /rk_stest_[0-9a-zA-Z]{16,32}/g,  // Test-safe synthetic Stripe pattern (avoids GitHub Push Protection)
    google: /AIzaSy[0-9A-Za-z-_]{33}/g,
    aws_key: /AKIA[0-9A-Z]{16}/g,
    // Tightened: only match aws_secret when preceded by key assignment context
    aws_secret: /aws_secret_access_key\s*[=:]\s*['"]?[A-Za-z0-9/+=]{40}/g
  };

  /**
   * Calculates the Shannon Entropy of a string.
   * High entropy (e.g. > 3.8 for length >= 16) indicates random/cryptographic keys.
   */
  static calculateEntropy(str: string): number {
    const len = str.length;
    if (len === 0) return 0;
    
    const frequencies: Record<string, number> = {};
    for (let i = 0; i < len; i++) {
      const char = str[i];
      frequencies[char] = (frequencies[char] || 0) + 1;
    }

    let entropy = 0;
    for (const char in frequencies) {
      const p = frequencies[char] / len;
      entropy -= p * Math.log2(p);
    }
    return entropy;
  }

  /**
   * Scrubs matching patterns and high-entropy literals from text.
   */
  scrub(content: string): ScrubberResult {
    let result = content;
    let secretsCount = 0;
    const detectedTypes: string[] = [];

    // 1. Scrub known regex patterns
    for (const [key, regex] of Object.entries(SecretScrubber.PATTERNS)) {
      const matches = result.match(regex);
      if (matches) {
        secretsCount += matches.length;
        detectedTypes.push(key.toUpperCase());
        result = result.replace(regex, `[SCRUBBED_${key.toUpperCase()}_KEY]`);
      }
    }

    // 2. Scan for high-entropy string literals (e.g. in quotes)
    // Matches single quotes, double quotes, and backticks containing no spaces
    const quoteRegex = /(["'`])([^\s"'`]{16,128})\1/g;
    let match;
    
    // We run the regex iteratively to find candidates
    const candidates: { fullMatch: string; literal: string }[] = [];
    quoteRegex.lastIndex = 0;
    while ((match = quoteRegex.exec(result)) !== null) {
      candidates.push({
        fullMatch: match[0],
        literal: match[2]
      });
    }

    // Process candidates and replace if entropy is high
    for (const candidate of candidates) {
      // Exclude strings that look like filesystem paths or URLs
      if (candidate.literal.includes('/') || candidate.literal.includes('\\') || candidate.literal.includes(':')) {
        continue;
      }

      const entropy = SecretScrubber.calculateEntropy(candidate.literal);
      
      // Heuristic: string >= 16 chars with Shannon entropy >= 3.8 is likely a secret
      if (entropy >= 3.8) {
        // Double check it's not already scrubbed by pattern matching
        if (candidate.literal.startsWith('[SCRUBBED_')) {
          continue;
        }

        secretsCount++;
        if (!detectedTypes.includes('ENTROPY_LITERAL')) {
          detectedTypes.push('ENTROPY_LITERAL');
        }

        const quoteChar = candidate.fullMatch[0];
        const replacement = `${quoteChar}[SCRUBBED_HIGH_ENTROPY_SECRET]${quoteChar}`;
        
        // Use split-join to safely replace all occurrences of this exact literal
        result = result.split(candidate.fullMatch).join(replacement);
      }
    }

    return {
      scrubbedContent: result,
      secretsCount,
      detectedTypes
    };
  }
}
