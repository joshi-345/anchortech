import { SecretScrubber } from '../src/core/secret_scrubber';

function runTest() {
  console.log('Initializing SecretScrubber tests...');
  const scrubber = new SecretScrubber();

  const sampleCode = `
    const stripeKey = "mock_stripe_51Nz3XYZ9876543210ABCDEF1";
    const googleKey = 'AIzaSyD-1234567890abcdefghijklmnopqr';
    const awsKey = "AKIAIOSFODNN7EXAMPLE";
    const dbPassword = "x9!fR2$zPq7#mLk1vWp"; // High entropy secret
    
    // Normal values that should NOT be scrubbed
    const filePath = "dist/cli/index.js";
    const welcomeMessage = "Hello and welcome to the application dashboard!";
    const endpoint = "https://example.com/api/v1/users";
  `;

  console.log('Scrubbing sample content...');
  const result = scrubber.scrub(sampleCode);

  console.log(`Scrubbed secrets count: ${result.secretsCount}`);
  console.log(`Detected types: ${result.detectedTypes.join(', ')}`);
  console.log('\n--- Scrubbed Output ---');
  console.log(result.scrubbedContent);
  console.log('-----------------------\n');

  // Assertions
  if (result.secretsCount < 4) {
    throw new Error(`Expected at least 4 secrets to be detected, found ${result.secretsCount}`);
  }

  // Check known pattern replacements
  if (result.scrubbedContent.includes('mock_stripe_')) {
    throw new Error('Stripe key was not scrubbed!');
  }
  if (result.scrubbedContent.includes('AIzaSy')) {
    throw new Error('Google API key was not scrubbed!');
  }
  if (result.scrubbedContent.includes('AKIAIOSFODNN7EXAMPLE')) {
    throw new Error('AWS Access Key ID was not scrubbed!');
  }
  if (result.scrubbedContent.includes('x9!fR2$zPq7#mLk1vWp')) {
    throw new Error('High entropy password literal was not scrubbed!');
  }

  // Check safety checks (no false positives)
  if (!result.scrubbedContent.includes('dist/cli/index.js')) {
    throw new Error('File path was incorrectly scrubbed!');
  }
  if (!result.scrubbedContent.includes('Hello and welcome')) {
    throw new Error('Normal sentence was incorrectly scrubbed!');
  }
  if (!result.scrubbedContent.includes('https://example.com/api/v1/users')) {
    throw new Error('API Endpoint URL was incorrectly scrubbed!');
  }

  console.log('[PASS] SecretScrubber replacement and safety checks passed!');

  // Mock API integration check: prove we block secrets from entering outbound requests
  console.log('Testing secure LLM request wrapper mock...');
  
  function mockSendToLLM(payload: string) {
    // Assert that the payload contains no secrets
    const unscrubbedKeys = ['mock_stripe_', 'AIzaSy', 'AKIA', 'x9!fR2'];
    for (const key of unscrubbedKeys) {
      if (payload.includes(key)) {
        throw new Error(`CRITICAL SECURITY FAILURE: Found unscrubbed key prefix "${key}" in LLM payload!`);
      }
    }
    console.log('[PASS] Mock LLM payload verified: no unscrubbed secrets detected.');
  }

  // Simulate payload preparation
  const rawPrompt = `Fix the following code:\n${sampleCode}`;
  const scrubbedPrompt = scrubber.scrub(rawPrompt).scrubbedContent;

  mockSendToLLM(scrubbedPrompt);

  console.log('\n[PASS] SecretScrubber tests passed successfully!');
}

try {
  runTest();
} catch (error: any) {
  console.error('[FAIL] SecretScrubber test failed:', error.message);
  process.exit(1);
}
