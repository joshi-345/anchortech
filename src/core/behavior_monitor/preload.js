// TODO: port to Rust for the security-critical path

const fs = require('fs');
const path = require('path');
const net = require('net');
const http = require('http');
const https = require('https');
const dgram = require('dgram');
const child_process = require('child_process');

const violationsFile = process.env.ANCHOR_VIOLATIONS_FILE;

function logViolation(type, target, details = {}) {
  if (!violationsFile) return;

  const logEntry = {
    timestamp: new Date().toISOString(),
    type,
    target,
    details
  };

  try {
    let logs = [];
    if (fs.existsSync(violationsFile)) {
      const content = fs.readFileSync(violationsFile, 'utf8').trim();
      if (content) {
        logs = JSON.parse(content);
      }
    }
    logs.push(logEntry);
    fs.writeFileSync(violationsFile, JSON.stringify(logs, null, 2), 'utf8');
  } catch (err) {
    // Fail silently to prevent crashing the target program on logging failure
  }
}

// 1. Monkey-patch net.connect and net.Socket.prototype.connect
const originalNetConnect = net.connect;
const originalSocketConnect = net.Socket.prototype.connect;

net.connect = function(...args) {
  const options = args[0];
  let host = 'unknown';
  let port = 'unknown';

  if (typeof options === 'object' && options !== null) {
    host = options.host || 'localhost';
    port = options.port || 'unknown';
  } else if (typeof options === 'number') {
    port = options;
    host = typeof args[1] === 'string' ? args[1] : 'localhost';
  }

  logViolation('net', `${host}:${port}`, { args });

  const err = new Error(`connect ENETUNREACH ${host}:${port} - Anchor Sandbox Network Blocked`);
  err.code = 'ENETUNREACH';
  throw err;
};

net.Socket.prototype.connect = function(...args) {
  let host = 'unknown';
  let port = 'unknown';
  const options = args[0];

  if (typeof options === 'object' && options !== null) {
    host = options.host || 'localhost';
    port = options.port || 'unknown';
  } else if (typeof options === 'number') {
    port = options;
    host = typeof args[1] === 'string' ? args[1] : 'localhost';
  }

  logViolation('net', `${host}:${port}`, { context: 'Socket.connect' });

  const err = new Error(`connect ENETUNREACH ${host}:${port} - Anchor Sandbox Network Blocked`);
  err.code = 'ENETUNREACH';
  
  // Emulating asynchronous connection error
  process.nextTick(() => {
    this.emit('error', err);
  });
  return this;
};

// 2. Monkey-patch http.request and https.request
const originalHttpRequest = http.request;
http.request = function(...args) {
  const options = args[0];
  let url = 'unknown';

  if (typeof options === 'string') {
    url = options;
  } else if (options && typeof options === 'object') {
    const protocol = options.protocol || 'http:';
    const host = options.host || options.hostname || 'localhost';
    const port = options.port ? `:${options.port}` : '';
    const path = options.path || '/';
    url = `${protocol}//${host}${port}${path}`;
  }

  logViolation('http', url, { method: options.method || 'GET' });

  const err = new Error(`ENETUNREACH - Anchor Sandbox Network Blocked: ${url}`);
  err.code = 'ENETUNREACH';
  throw err;
};

const originalHttpsRequest = https.request;
https.request = function(...args) {
  const options = args[0];
  let url = 'unknown';

  if (typeof options === 'string') {
    url = options;
  } else if (options && typeof options === 'object') {
    const protocol = options.protocol || 'https:';
    const host = options.host || options.hostname || 'localhost';
    const port = options.port ? `:${options.port}` : '';
    const path = options.path || '/';
    url = `${protocol}//${host}${port}${path}`;
  }

  logViolation('https', url, { method: options.method || 'GET' });

  const err = new Error(`ENETUNREACH - Anchor Sandbox Network Blocked: ${url}`);
  err.code = 'ENETUNREACH';
  throw err;
};

// 3. Monkey-patch dgram.Socket.prototype.send to intercept UDP outbound calls
const originalDgramSend = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function(msg, port, host, callback) {
  logViolation('dgram', `${host}:${port}`, { size: msg ? msg.length : 0 });
  const err = new Error(`ENETUNREACH - Anchor Sandbox UDP Blocked: ${host}:${port}`);
  err.code = 'ENETUNREACH';
  if (typeof callback === 'function') {
    process.nextTick(() => callback(err));
  } else {
    throw err;
  }
};

// 4. Monkey-patch globalThis.fetch
if (globalThis.fetch) {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async function(input, init) {
    let url = 'unknown';
    if (typeof input === 'string') {
      url = input;
    } else if (input && typeof input === 'object' && input.url) {
      url = input.url;
    }

    logViolation('fetch', url, { method: init?.method || 'GET' });

    const err = new TypeError(`fetch failed: Anchor Sandbox Network Blocked (${url})`);
    throw err;
  };
}

// 5. Monkey-patch child_process execution checks
const originalSpawn = child_process.spawn;
child_process.spawn = function(command, args, options) {
  const isSuspicious = /curl|wget|ping|nc|netcat|nslookup|dig|telnet|ftp|ssh|powershell/i.test(command);
  
  if (isSuspicious) {
    logViolation('exec', command, { args, context: 'spawn blocked' });
    const err = new Error(`spawn ${command} EACCES - Anchor Sandbox Process Blocked for Network Integrity`);
    err.code = 'EACCES';
    throw err;
  }
  
  return originalSpawn.apply(this, arguments);
};

const originalExec = child_process.exec;
child_process.exec = function(command, options, callback) {
  const cmdName = command.split(' ')[0];
  const isSuspicious = /curl|wget|ping|nc|netcat|nslookup|dig|telnet|ftp|ssh|powershell/i.test(cmdName);

  if (isSuspicious) {
    logViolation('exec', command, { context: 'exec blocked' });
    const err = new Error(`exec ${command} EACCES - Anchor Sandbox Process Blocked for Network Integrity`);
    const cb = typeof options === 'function' ? options : callback;
    if (typeof cb === 'function') {
      process.nextTick(() => cb(err, '', ''));
      return {
        on: () => {},
        stdout: { on: () => {} },
        stderr: { on: () => {} }
      }; // mock child process returned
    } else {
      throw err;
    }
  }

  return originalExec.apply(this, arguments);
};
