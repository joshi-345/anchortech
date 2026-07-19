import { ASTDiffEngine } from '../../src/core/ast_diff';
import * as path from 'path';

async function runTest() {
  console.log('Initializing ASTDiffEngine tests...');
  const engine = new ASTDiffEngine();
  const workspacePath = path.resolve(__dirname, '../..');

  const oldCode = `
    // Deprecated request library import
    const request = require('request');

    function requestData(url, callback) {
      console.log("Fetching from url: " + url);
      request.get(url, function(error, response, body) {
        if (error) {
          callback(error);
        } else {
          callback(null, JSON.parse(body));
        }
      });
    }

    class DataProcessor {
      process(data) {
        return data.value * 2;
      }
    }
  `;

  // Code version B: fixed callback, added helper function, reformatted DataProcessor (whitespace/comments only)
  const newCode = `
    // Standard modern fetch import
    const fetch = require('node-fetch');

    function requestData(url) {
      console.log("Fetching from url: " + url);
      return fetch(url).then(res => res.json());
    }

    function logSuccess(msg) {
      console.log("SUCCESS:", msg);
    }

    class DataProcessor {
      /* 
       * Process data elements securely.
       * Added some formatting details.
       */
      process(data) {
        
        return data.value * 2; // formatting modified but structure unchanged!
      }
    }
  `;

  console.log('Running structural AST diff...');
  const result = await engine.diff('app.js', oldCode, newCode, workspacePath);

  console.log('\n--- AST Diff Output ---');
  for (const change of result.changes) {
    console.log(` • ${change}`);
  }
  console.log('-----------------------\n');

  // Assertions
  if (!result.hasChanges) {
    throw new Error('Expected structural changes, but none were reported!');
  }

  // Expect changes related to imports
  if (!result.changes.includes("Added import from 'node-fetch'")) {
    throw new Error("Expected to report added import of 'node-fetch'.");
  }
  if (!result.changes.includes("Removed import from 'request'")) {
    throw new Error("Expected to report removed import of 'request'.");
  }

  // Expect changes related to functions
  if (!result.changes.includes("Modified function 'requestData'")) {
    throw new Error("Expected to report modification of 'requestData' function.");
  }
  if (!result.changes.includes("Added function 'logSuccess'")) {
    throw new Error("Expected to report addition of 'logSuccess' function.");
  }

  // Expect Class DataProcessor to NOT be reported as modified, because only its comments/whitespace changed!
  const hasProcessorChange = result.changes.some(c => c.includes('DataProcessor') || c.includes('process'));
  if (hasProcessorChange) {
    throw new Error("Expected NO structural change reported for DataProcessor class, as only spacing and comments were altered.");
  }

  console.log('[PASS] DataProcessor format changes ignored, actual structural differences correctly isolated.');
  console.log('\n[PASS] ASTDiffEngine tests passed successfully!');
}

try {
  runTest();
} catch (error: any) {
  console.error('[FAIL] ASTDiffEngine test failed:', error.message);
  process.exit(1);
}
