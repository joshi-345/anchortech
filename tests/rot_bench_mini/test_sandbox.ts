import { getSandboxProvider } from '../../src/core/sandbox';
import * as path from 'path';
import * as fs from 'fs';

async function runTest() {
  const workspacePath = path.resolve(__dirname, '../..');
  console.log(`Initializing sandbox provider for workspace: ${workspacePath}`);

  const provider = await getSandboxProvider(workspacePath);
  console.log(`Selected Provider: ${provider.constructor.name}`);

  console.log('Initializing sandbox...');
  await provider.initialize();
  console.log(`Sandbox scratchpath created at: ${provider.sandboxPath}`);

  // Test writeFile
  console.log('Writing test file in sandbox...');
  const testFileName = 'sandbox-test-file.txt';
  const testContent = `Hello from sandbox! Time is ${Date.now()}`;
  await provider.writeFile(testFileName, testContent);

  // Test readFile
  console.log('Reading test file back...');
  const readContent = await provider.readFile(testFileName);
  if (readContent !== testContent) {
    throw new Error(`Content mismatch! Expected "${testContent}", got "${readContent}"`);
  }
  console.log('[PASS] File Write/Read test passed.');

  // Test execute
  console.log('Executing simple node script in sandbox...');
  const scriptName = 'test-run.js';
  await provider.writeFile(scriptName, `console.log("SUCCESS RUN"); console.error("ERR RUN"); process.exit(0);`);

  const runResult = await provider.execute('node', [scriptName]);
  console.log('Execution result:', runResult);

  if (runResult.exitCode !== 0) {
    throw new Error(`Execute failed with exit code: ${runResult.exitCode}`);
  }
  if (!runResult.stdout.includes('SUCCESS RUN')) {
    throw new Error(`Expected stdout to contain "SUCCESS RUN", got: "${runResult.stdout}"`);
  }
  if (!runResult.stderr.includes('ERR RUN')) {
    throw new Error(`Expected stderr to contain "ERR RUN", got: "${runResult.stderr}"`);
  }
  console.log('[PASS] Command execution test passed.');

  // Verify node_modules junction exists
  const junctionPath = path.join(provider.sandboxPath, 'node_modules');
  if (!fs.existsSync(junctionPath)) {
    throw new Error(`Junction node_modules was not created inside the sandbox!`);
  }
  console.log('[PASS] Junction node_modules verification passed.');

  console.log('Cleaning up sandbox...');
  await provider.cleanup();

  if (fs.existsSync(provider.sandboxPath)) {
    throw new Error(`Sandbox directory was not deleted after cleanup!`);
  }
  console.log('[PASS] Cleanup verification passed.');

  // Double check host node_modules was NOT deleted (critical junction safety check)
  const hostNodeModules = path.join(workspacePath, 'node_modules');
  if (!fs.existsSync(hostNodeModules)) {
    throw new Error(`CRITICAL FAIL: Host node_modules was deleted during sandbox cleanup!`);
  }
  console.log('[PASS] Host node_modules safety verification passed.');

  console.log('\n[PASS] Sandbox provider tests passed successfully!');
}

try {
  runTest();
} catch (error: any) {
  console.error('[FAIL] Sandbox test failed:', error.message);
  process.exit(1);
}
