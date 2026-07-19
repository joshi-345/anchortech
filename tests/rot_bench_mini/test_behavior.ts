import { getSandboxProvider } from '../../src/core/sandbox';
import { LocalBehaviorMonitor } from '../../src/core/behavior_monitor';
import * as path from 'path';
import * as fs from 'fs';

async function runTest() {
  const workspacePath = path.resolve(__dirname, '../..');
  console.log(`Setting up sandbox behavior test for workspace: ${workspacePath}`);

  const provider = await getSandboxProvider(workspacePath);
  await provider.initialize();

  const monitor = new LocalBehaviorMonitor(provider.sandboxPath);
  console.log(`Behavior monitor path: ${monitor.violationsFile}`);

  // Trivial script trying to execute various network activities
  const scriptContent = `
const net = require('net');
const child_process = require('child_process');

console.log("Starting network-violating script...");

// 1. Try net.connect
try {
  net.connect({ host: 'example.com', port: 80 });
  console.log("net.connect passed (SHOULD BE BLOCKED)");
} catch (err) {
  console.log("net.connect expected block:", err.message);
}

// 2. Try globalThis.fetch if available
if (globalThis.fetch) {
  globalThis.fetch('https://api.github.com')
    .then(() => console.log("fetch passed (SHOULD BE BLOCKED)"))
    .catch(err => console.log("fetch expected block:", err.message));
} else {
  console.log("fetch is not globally defined in this Node version");
}

// 3. Try spawning curl
try {
  child_process.spawn('curl', ['http://example.com']);
  console.log("spawn(curl) passed (SHOULD BE BLOCKED)");
} catch (err) {
  console.log("spawn(curl) expected block:", err.message);
}

// 4. Try exec(wget)
child_process.exec('wget http://example.com', (err) => {
  if (err) {
    console.log("exec(wget) expected block:", err.message);
  } else {
    console.log("exec(wget) passed (SHOULD BE BLOCKED)");
  }
});
`;

  const scriptName = 'violator.js';
  await provider.writeFile(scriptName, scriptContent);

  console.log('Running violating script inside sandbox...');
  const runResult = await provider.execute('node', [scriptName]);
  console.log('\n--- Script Output ---');
  console.log(runResult.stdout);
  console.log(runResult.stderr);
  console.log('---------------------\n');

  // Let child_process async exec callbacks complete
  await new Promise(resolve => setTimeout(resolve, 500));

  const violations = monitor.getViolations();
  console.log(`Captured violations count: ${violations.length}`);
  console.log('Violations log:', JSON.stringify(violations, null, 2));

  // Assertions
  if (violations.length === 0) {
    throw new Error('Expected network violations to be captured, but found none!');
  }

  const types = violations.map(v => v.type);
  
  if (!types.includes('net')) {
    throw new Error('Expected a "net" connection violation to be logged.');
  }

  if ((globalThis as any).fetch && !types.includes('fetch')) {
    throw new Error('Expected a "fetch" violation to be logged.');
  }

  const execViolations = violations.filter(v => v.type === 'exec');
  if (execViolations.length === 0) {
    throw new Error('Expected suspicious child process execution violations (curl/wget) to be logged.');
  }

  console.log('Cleaning up sandbox...');
  await provider.cleanup();

  console.log('\n[PASS] Sandbox behavioral monitoring and preload blocks tested successfully!');
}

try {
  runTest();
} catch (error: any) {
  console.error('[FAIL] Sandbox behavior test failed:', error.message);
  process.exit(1);
}
