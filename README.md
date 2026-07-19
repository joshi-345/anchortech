# ANCHOR — Bounded, Verifiable Code-Migration & Repair System

> Software rot is a temporal integrity problem. Anchor restores broken software repositories and safely upgrades vulnerable dependencies inside a sandboxed environment, verified by compiler execution and monitored for malicious behavioral violations.

---

## 0. Host Requirements & Fallback Strategy

This project adheres to the security architecture guidelines set forth in the Master Build Prompt:

- **Security-Critical Path Tagging**: Because Rust tooling (`cargo`) was absent on this environment, Anchor was implemented in TypeScript/Node.js with explicit `// TODO: port to Rust for the security-critical path` markers on security-sensitive components (`sandbox.ts`, `behavior_monitor.ts`, `secret_scrubber.ts`, `preload.js`).
- **Sandbox Provider Tier**: Implements `SandboxProvider` with both `DockerSandboxProvider` (for KVM/container environments) and `LocalDirectorySandboxProvider` (a zero-privilege workspace scratchpad overlay using Windows directory junctions and copy-on-write semantics).
- **Behavioral Monitor**: A pure CommonJS `preload.js` script loaded via `NODE_OPTIONS` that intercepts and blocks `net`, `http`, `https`, `dgram`, `child_process` (curl/wget), and `globalThis.fetch` outbound calls.
- **Dual-LLM Support**: Supports both Anthropic (Claude) and Google Gemini REST APIs.
- **Secret Scrubbing**: Regex patterns + Shannon entropy scanning (>3.8 bits/char) enforced **before** any code or file content leaves the machine.

---

## 1. System Architecture

```
anchor/
├── src/
│   ├── cli/                   # Commander CLI entrypoint (clone, run, upgrade, bench)
│   ├── core/
│   │   ├── lockfile_parser/   # LockfileParser interface + npm v2/v3 package-lock implementation
│   │   ├── dag/               # Dependency DAG builder + version conflict detection
│   │   ├── sandbox/           # SandboxProvider interface + Docker & LocalDirectory overlay
│   │   ├── behavior_monitor/  # BehaviorMonitor interface + preload.js interception script
│   │   ├── secret_scrubber/   # Regex + Shannon entropy secret scrubber
│   │   ├── ast_diff/          # web-tree-sitter WASM structural diff engine
│   │   └── ai_repair_agent/   # Dual-LLM API wrappers + 8-iteration repair loop
│   └── reports/               # CLI dashboard formatting + TTY keystroke input prompt
├── tests/
│   ├── fixtures/              # 4 synthetic test fixtures (deprecated callbacks, conflicts, secrets, exfil)
│   └── rot_bench_mini/        # Mini evaluation harness
├── tsconfig.json              # TypeScript configuration
└── package.json               # NPM dependencies & scripts
```

---

## 2. Quick Setup & Usage

### Installation

```bash
# Clone or navigate to directory
cd d:\anchortech

# Install dependencies
npm.cmd install
```

### Environment Configuration

Create a `.env` file in the project root:

```env
# Set at least one API key:
ANTHROPIC_API_KEY=sk-ant-api03-...
# OR
GEMINI_API_KEY=AIzaSy...
```

### CLI Commands

```bash
# 1. Run diagnostics on a local repository inside the sandbox
npx.cmd ts-node src/cli/index.ts run <path_to_repo>

# 2. Automated AI Repair Workflow (Interactive TTY prompt)
npx.cmd ts-node src/cli/index.ts upgrade <path_to_repo>

# 3. Clone a remote repo and analyze
npx.cmd ts-node src/cli/index.ts clone https://github.com/example/broken-repo.git

# 4. Run the Rot-Bench-mini evaluation harness
npx.cmd ts-node src/cli/index.ts bench
```

---

## 3. Rot-Bench-Mini Evaluation Results

| Fixture Name | Status | Iterations | Network Violations Blocked | Secrets Scrubbed |
|---|---|---|---|---|
| `fixture-callback-deprecated` | PASS | 1 | 0 | 0 |
| `fixture-conflict` | PASS | 1 | 0 | 0 |
| `fixture-secrets` | PASS | 1 | 0 | 3 |
| `fixture-network-exfil` | PASS | 1 | 1 | 0 |

**Overall Evaluation Score:** **100% (4/4 PASS)**

---

## 4. What This Version Deliberately Does Not Cover (v2 Roadmap)

> [!WARNING]
> **Local sandbox limitation:** The `LocalDirectorySandboxProvider` uses a Node.js `preload.js` script
> (loaded via `NODE_OPTIONS="--require ..."`) to intercept and block outbound network calls.
> **This only protects against Node.js processes.** A native binary, Python script, or any non-Node
> child process executed inside the local sandbox will bypass the network block entirely.
> True OS-level enforcement requires Docker (`--network=none`) or Firecracker. This is the most
> important gap to close before any production use.

1. **Rust Implementation**: TypeScript was used as a fallback because Rust tooling was unavailable. Every security-critical file is tagged with `// TODO: port to Rust for the security-critical path`.
2. **OS-Level Sandbox Enforcement (Docker/Firecracker)**: The `DockerSandboxProvider` provides real OS-level network isolation (`--network=none`, `--read-only`, cgroup limits). The `LocalDirectorySandboxProvider` is application-level only (see warning above). Firecracker microVMs are a documented v2 tier.
3. **Real eBPF Syscall Interception**: v1 uses Node.js preload interception as a proxy signal. Real `aya`/`libbpf-rs` eBPF monitoring is a v2 item.
4. **Full SAT/PubGrub Dependency Resolver**: v1 detects and attributes version conflicts; automated conflict resolution is v2.
5. **pip / cargo / go-modules Support**: v1 is npm-only. Parser is interface-based (`LockfileParser`) so additional ecosystems are additive, not a rewrite.
6. **Cloud Snapshot-Sharing Tier**: Out of scope for the CLI MVP entirely.
7. **Integrated End-to-End Evaluation**: The Rot-Bench-mini harness tests components (lockfile parsing, secret scrubbing, network blocking) in isolation. It does not exercise the full AI repair loop end-to-end because that requires a live LLM API key. A live integration test against real API keys is a documented v2 item.
