# Anchor Rulebook

This rulebook governs use and development of Anchor. Its purpose is to keep
repository repair bounded, reviewable, and safe.

## 1. Core principles

1. Treat every repository being repaired as untrusted input.
2. Make the smallest change that addresses the verified failure.
3. A passing build is evidence, not proof: preserve existing behaviour unless a
   change is explicitly required.
4. Never trade security controls for a faster repair.
5. Do not claim guarantees that the selected sandbox cannot provide.

## 2. Safety boundaries (non-negotiable)

- Run all diagnostics, installs, builds, and generated-code verification in a
  sandbox. Do not execute target-repository commands directly on the host.
- Prefer `DockerSandboxProvider` for untrusted or production repositories. Its
  network isolation is the only implemented OS-level network boundary.
- Treat `LocalDirectorySandboxProvider` as a development fallback only. Its
  Node preload monitor does not contain native binaries, Python, or other
  non-Node processes.
- Keep repair writes inside the sandbox until the user explicitly accepts the
  proposed patch. The host repository must remain unchanged on failure,
  cancellation, or rejection.
- Do not expose source, logs, prompts, diffs, or environment data to an LLM
  until `SecretScrubber` has processed them. Never add raw secret logging.
- Do not disable the behavior monitor, secret scrubber, sandbox cleanup, or
  resource/network restrictions to make a test pass.
- Treat lockfiles, package scripts, generated files, and LLM responses as
  untrusted input. Validate shape, paths, and content before using them.

## 3. Repair workflow

1. Create and initialize a sandbox copy of the target repository.
2. Capture the real build failure and locate the implicated file(s); do not
   guess or hard-code a target file.
3. Parse the npm lockfile when present and record dependency conflicts.
4. Apply only structured, sandbox-local conflict overrides. Explain every
   override in the final report.
5. Scrub all LLM-bound context, request the smallest patch, and reject invalid
   model output without writing it.
6. Verify each candidate in the sandbox using the configured build command.
7. Report the exact verification result, outbound-call violations, secrets
   scrubbed, iteration count, and estimated LLM usage.
8. Show the proposed change and require an explicit user decision before any
   host-repository write.

Stop rather than guess when a dependency is missing, verification cannot run,
the sandbox boundary is insufficient, or repeated attempts are not improving
the error.

## 4. Code-change rules

- Keep security-critical code simple, defensive, and auditable. Preserve the
  existing `TODO: port to Rust for the security-critical path` markers until a
  verified Rust replacement exists.
- Use typed interfaces for subsystem boundaries (`SandboxProvider`,
  `LLMProvider`, lockfile parsers, and monitors). Avoid `any` in new code unless
  validating untrusted input at that boundary.
- Never interpolate untrusted values into shell command strings. Prefer
  argument arrays and validate all file paths remain under the sandbox root.
- Do not broaden permissions, turn off read-only/network limits, or add hidden
  host fallbacks without an explicit design decision and tests.
- Keep CLI output honest. Distinguish a successful build from a fully tested
  repair, and a local monitor alert from OS-level enforcement.
- Preserve user changes. Do not reformat or alter unrelated files.

## 5. Testing and verification

- Compile with `npm run build` only. Do not use bare `npx tsc`; it can select a
  TypeScript version different from the lockfile-pinned project binary.
- Run `npm test` before delivering a behavior-changing change. For focused
  work, run the relevant `test:*` script first, then the full suite when
  practical.
- Add or update a regression test for every fixed defect, especially around
  malformed LLM output, path traversal, host writes, network blocking, secret
  scrubbing, dependency conflicts, and cleanup.
- Never require real API keys or a network connection for unit tests. Mock LLM
  providers and use the existing fixtures.
- State what was run and any verification that was not run.

## 6. Reporting and review

Every repair result must say:

- whether the sandbox build passed;
- what files and dependency overrides were proposed;
- whether any behavior-monitor violations occurred;
- how many secrets were scrubbed before external calls;
- the number of repair attempts, token count, and estimated cost; and
- whether the user accepted or rejected applying the patch.

Do not apply a change merely because two models agree. Consensus is a review
signal, not a verification gate.

## 7. Change checklist

Before merging or releasing, confirm:

- [ ] The change is scoped to a verified problem.
- [ ] Sandbox and host-write boundaries remain intact.
- [ ] No unsanitized data can reach an external provider.
- [ ] New commands and paths are validated and safely quoted/parameterized.
- [ ] Relevant regression tests and `npm run build` pass.
- [ ] Documentation accurately describes current limits.

## 8. Scope, authority, and threat model

Anchor operates on repositories that may contain mistakes, vulnerable
dependencies, or deliberately unsafe commands. The target repository, its Git
metadata, package manifests, lockfiles, build output, generated files, package
scripts, remote URLs, LLM responses, and repair-memory entries are all
untrusted inputs.

The user authorizes investigation and sandbox-local repair candidates. This
does not authorize an implicit change to the host repository, disclosure of
private content to an external provider, use of the host network, or changes
outside the requested target path.

The following principles govern every decision:

1. Constrain before executing: execute target commands only via a
   `SandboxProvider`.
2. Validate before consuming: parse and type-check externally supplied data at
   its boundary.
3. Preserve before proposing: do not discard uncommitted work or replace files
   outside a proposed repair.
4. Fail closed: a missing safety control stops the workflow; it is not an
   invitation to create a weaker silent fallback.
5. Be specific: distinguish a build result from test, runtime, or production
   verification.

## 9. Detailed sandbox operating procedure

### 9.1 Selecting the provider

Use `DockerSandboxProvider` for untrusted, production, security-sensitive, or
native-dependency repositories. It is Anchor's implemented OS-level boundary:
the container has no network, a read-only container root, and resource limits.

`LocalDirectorySandboxProvider` is a development-only fallback. The Node
preload monitor blocks selected Node-level APIs but does not constrain native
programs, Python, other runtimes, or arbitrary child processes. Do not describe
local mode as a secure or complete network sandbox.

If Docker is unavailable and a target can execute native or non-Node code,
stop and report that no adequate isolation boundary is available. Do not weaken
Docker flags or enable host-network execution to make a run complete.

### 9.2 Lifecycle requirements

For every diagnostic or repair run:

1. Resolve the requested target path and ensure it exists.
2. Create a new unique sandbox directory.
3. Copy target files while excluding `.git`, `node_modules`, and existing
   sandbox workspaces.
4. Ensure every resulting path is contained within the sandbox root.
5. Run install, build, test, and generated-code commands only through the
   provider.
6. Read monitor results before cleanup.
7. Clean up after success, rejection, failure, cancellation, and exceptions.

Never pass host credentials, SSH agents, API tokens, browser sessions, or a
full host environment into a sandbox. Cleanup failures must be reported rather
than ignored.

### 9.3 Command and path safety

- Prefer executable plus argument arrays. Do not interpolate untrusted values
  into a shell command string.
- Resolve a path before testing containment, then use path-aware containment
  checks rather than a string prefix.
- Reject traversal, absolute paths, and unexpected file paths from model
  output unless they are explicitly validated under the intended root.
- Validate command names and arguments against the intended workflow.
- Preserve execution resource limits and network restrictions.
- Do not introduce `eval`, hidden host-process fallbacks, or undocumented
  network access.

## 10. External data and secret-handling procedure

### 10.1 What must be scrubbed

`SecretScrubber` must run before repository-derived data is sent to an LLM or
any other external service. This includes file contents, raw compiler errors,
attempt history, lockfile summaries, diffs, repair-memory content, consensus
prompts, and debug context.

Only the scrubbed payload can be transmitted. Record redaction counts, never
the matched values. Treat high-entropy strings as sensitive unless a reviewed
rule proves otherwise.

### 10.2 Logging rules

Do not log API keys, authorization headers, cookies, private keys, full `.env`
files, raw environment variables, or unsanitized model prompts. Normal CLI
output should show concise, scrubbed diagnostics rather than complete source
files. Debug features must preserve the same scrub-before-output guarantee.

### 10.3 External-provider constraints

- Use only explicitly configured providers.
- Send the minimum context required for the active, verified failure.
- Do not send the whole repository merely for convenience.
- Treat every provider response as untrusted until validation and sandbox
  verification complete.
- Count tokens and cost across retries; never hide cost caused by a retry loop.

## 11. Diagnosis and dependency-resolution rules

### 11.1 Evidence-first diagnosis

Use actual sandbox build or test output as the primary failure signal. Error
locators may identify likely files, but every path must be validated before it
is read or written. Do not hard-code `index.js`, invent a file, or assume that
the first emitted error is the root cause.

When a failure is ambiguous, report the ambiguity and request a narrower scope
or stop safely. Never fabricate an error, dependency constraint, or API.

### 11.2 Lockfiles and overrides

- Parse npm lockfiles only through the project lockfile parser.
- Treat malformed/unsupported lockfiles as diagnostic failures, not a reason to
  guess at versions.
- Apply `overrides` only to the sandbox `package.json`.
- Report each forced package/version and the conflict that motivated it.
- Do not perform automatic major upgrades, erase integrity information,
  regenerate unrelated lockfile sections, or broadly use `--force` or legacy
  peer-dependency bypasses.
- Stop when an override enables installation but breaks the package’s required
  API. That is a compatibility decision requiring review.

### 11.3 Environment classification

Classify missing modules, unavailable system libraries, Docker absence,
native-toolchain failures, browser/database requirements, and blocked network
access as environment/dependency conditions. Do not spend LLM iterations trying
to fix such conditions with source changes.

Reports must distinguish a source defect, a version conflict, an unavailable
dependency/toolchain, an inadequate sandbox boundary, and an unresolved repair.

## 12. AI repair-loop specification

### 12.1 Allowed prompt context

Each repair prompt should contain only the current verified error, the
validated target file path, the current sandbox copy of that file, relevant
structured conflict data, and a concise scrubbed history of failed attempts.
The prompt must request the smallest compatible change and a strict
machine-readable response. It must prohibit unrelated refactoring and invented
library APIs.

### 12.2 Response-validation gate

Before writing any proposal:

1. Remove an optional Markdown fence safely and parse JSON.
2. Validate required field names, types, and non-empty content.
3. Validate the response file path against the selected target file.
4. In diff mode, reject invalid or non-applicable unified diffs.
5. In full-content mode, reject missing, non-string, or whitespace-only output.
6. Write only the accepted proposal to the sandbox copy.

Malformed output counts as a failed attempt. It must not crash the loop, modify
the host, or be treated as a valid repair.

### 12.3 Iteration and stopping gates

- Respect the configured maximum number of attempts.
- Stop immediately after the selected sandbox verification command passes.
- Stop immediately on a boundary breach, scrubbing failure, invalid sandbox
  state, or required environment prerequisite that cannot be met safely.
- Stop early if error fingerprints repeat or become less specific across
  attempts, unless a human directs further investigation.
- Do not retry provider calls indefinitely.

### 12.4 Consensus and repair memory

Consensus is a review signal only. A second model cannot override validation,
sandbox verification, safety gates, or user approval. Report agreement and
meaningful divergence clearly.

Repair-memory entries may be used only when their code/error fingerprint match
the current input. They must be scrubbed, revalidated in the sandbox, and never
bypass the user-approval gate.

## 13. Host-write gate

The sandbox is the only writable location during repair by default. A host
write can happen only when all of these conditions hold:

1. The candidate passes the declared sandbox verification command.
2. The proposed change is displayed in a reviewable form.
3. The user explicitly accepts this specific proposed repair.
4. The final destination has been containment-checked under the requested host
   repository.

Rejection, cancellation, timeout, failure, or lack of an explicit answer means
discard the candidate and leave the host repository unchanged. A previous
approval cannot approve a later or different patch.

## 14. Development standards

### 14.1 Security-critical implementation

Sandboxing, process launch, path validation, secret scrubbing, behavioral
monitoring, and host-write approval are security-critical code. Keep their
control flow simple, defensive, and auditable. Preserve the existing Rust-port
TODO markers until tested Rust code actually replaces the critical path.

Prefer explicit TypeScript interfaces at boundaries such as `SandboxProvider`
and `LLMProvider`. Avoid new `any`; when untyped data is unavoidable, keep it
at the boundary and validate it immediately. Handle errors with actionable
messages and safe cleanup.

### 14.2 Change discipline

Do not make unrelated formatting changes, opportunistic dependency upgrades,
or broad lockfile rewrites. Preserve user changes in a dirty working tree.
Document intentional public API changes and cover them with tests.

Do not hide privileged work behind vaguely named helpers. A function that can
execute target code, call a provider, or modify the host must make that effect
clear at its call site and be tested accordingly.

## 15. Detailed test policy

Compile only with `npm run build`. Do not use bare `npx tsc`, because it may
select a TypeScript version different from the project-local, lockfile-pinned
compiler.

Run relevant focused tests first and `npm test` for behavior-changing work.
Every fixed defect needs a focused regression test. Safety-sensitive changes
also need adversarial coverage where relevant:

- malformed, empty, and mismatched LLM responses;
- failed diff application and invalid paths;
- attempted host writes before approval;
- cleanup after exceptions;
- blocked outbound calls;
- scrub-before-provider guarantees;
- lockfile conflict and override behavior;
- repair-loop caps and repeated-error stopping; and
- environment failures that must not become source-repair attempts.

Tests must be deterministic and must mock LLM providers. Unit tests may not
require real API keys, live external services, or unrestricted network access.

## 16. Exception and incident procedure

No exception silently bypasses a non-negotiable rule. Any temporary exception
requires explicit human approval, a written reason, narrow scope, expiry, and
follow-up work. Exceptions cannot permit secret disclosure, implicit host
writes, or execution outside an adequate sandbox boundary.

If Anchor observes or suspects an unexpected outbound call, secret exposure,
host write, path escape, or sandbox escape:

1. Stop the workflow and do not retry the action.
2. Retain only scrubbed diagnostic evidence necessary for investigation.
3. Clean up when this does not destroy necessary evidence.
4. Report the provider, affected paths, observed behavior, and known limits.
5. Resume only after the cause and remediation are reviewed.

## 17. Required repair report

Every diagnostic or repair result must state:

- target repository and selected sandbox provider;
- verification command and whether it passed;
- detected source errors, dependency conflicts, and environment blockers;
- proposed files/changes and sandbox-only overrides;
- behavior-monitor violations and targets;
- secrets scrubbed before external calls;
- attempts, tokens, and estimated cost;
- consensus outcome when requested;
- whether the host changed; and
- what verification did not run and why.

Use “sandbox build passed” rather than “fully repaired” unless the complete
claimed level of verification was actually performed.

## 18. Fast decision table

| Situation | Required response |
| --- | --- |
| Docker unavailable and target may execute native/non-Node code | Stop; local monitoring is insufficient. |
| Model response malformed or empty | Record a failed attempt; do not write it. |
| Secrets detected in prompt material | Transmit only scrubbed content. |
| Missing dependency/toolchain | Report environment blocker; do not request an AI code fix. |
| Candidate builds in sandbox | Show reviewable change and await explicit approval. |
| User rejects or does not answer | Discard candidate; preserve host state. |
| Monitor reports outbound activity | Stop and report; do not claim isolation succeeded. |
| Repeated attempts do not improve error | Stop early and surface the unresolved conflict. |

## 19. AI/ML pipeline governance

Anchor's AI/ML pipeline converts bounded, scrubbed repair evidence into a
proposed code change. It is a decision-support and patch-generation system,
not an autonomous authority to modify customer code. This section governs the
full pipeline: intake, data handling, prompting, model execution, evaluation,
release, and monitoring.

### 19.1 Pipeline stages and ownership

| Stage | Input | Required control | Output |
| --- | --- | --- | --- |
| Intake | Target path and requested operation | Verify scope; select suitable sandbox | Isolated run plan |
| Evidence | Build/test execution output | Sandbox-only execution; path validation | Verified failure record |
| Sanitization | Errors, source snippets, conflict data | `SecretScrubber` before external use | Scrubbed repair context |
| Inference | Scrubbed context | Schema-bound prompt and provider configuration | Candidate patch or invalid response |
| Validation | Model response | JSON, field, path, and diff validation | Sandbox-local candidate |
| Verification | Candidate and build/test command | Re-run in sandbox; collect monitor events | Pass/fail evidence |
| Review | Verified patch | Clear diff and user approval | Approved or rejected proposal |
| Learning | Scrubbed outcome metadata | Fingerprint match, retention limits, revalidation | Safe repair-memory entry |

Every stage must produce enough metadata to trace a repair from its reported
result back to the verification command, model configuration, and scrubbed
input fingerprint without retaining sensitive source content.

### 19.2 Data governance

- Define approved data classes: public fixture data, synthetic test data,
  scrubbed repository excerpts, scrubbed diagnostics, and aggregate metrics.
- Do not use raw customer repositories, credentials, private prompts, or host
  environment data as model-training material without explicit documented
  authorization and a separate data-governance review.
- Minimize data: capture only the target file, exact failure evidence, and
  relevant dependency context needed for the current repair.
- Version datasets, fixtures, prompt templates, scrubber rules, and evaluation
  manifests. A result must identify the versions used.
- Define retention limits for prompts, responses, caches, and logs. Deletion
  must also remove derived repair-memory entries when their source is removed.
- Inspect datasets for secrets and personally identifying information before
  training, fine-tuning, sharing, or evaluation.
- Keep access to evaluation artifacts least-privileged and auditable.

### 19.3 Model selection and configuration

Model providers and versions must be explicitly configured, logged as metadata,
and reproducible where the provider permits. Select models based on measured
schema compliance, repair correctness, cost, latency, and safety behavior—not
on marketing claims or a single successful example.

Configuration must specify:

- provider and model identifier;
- prompt-template version and response schema;
- maximum output size, retry limit, and total-cost budget;
- patch mode (`diff` or full content) and validation rules;
- consensus provider, if enabled; and
- the verification command and success criteria.

Changes to a model, system prompt, schema, temperature-like sampling setting,
or repair-memory matching rule are behavior changes. They require evaluation
against the versioned benchmark before release.

### 19.4 Prompt and inference controls

- Use structured, versioned prompts with strict JSON-only response schemas.
- Keep instructions separate from untrusted repository content. Repository text
  must never gain authority to alter tool permissions, disclosure rules, or
  verification requirements.
- Bound file size, diagnostic length, history length, output tokens, attempts,
  execution time, and monetary cost.
- Reject attempts to request credentials, broaden scope, run arbitrary commands,
  disable security controls, or write outside the approved target path.
- Run secret scrubbing both before the primary inference call and before any
  secondary consensus call.
- Store response parsing failures and schema violations as aggregate quality
  metrics, never as a reason to relax the schema silently.

### 19.5 Training and fine-tuning rules

Fine-tuning is optional and must not be introduced merely because a base model
occasionally fails. Before training, define the failure category, baseline
metric, target metric, evaluation set, rollback criteria, and privacy review.

- Train only on authorized, scrubbed, versioned examples.
- Keep train, validation, and test examples disjoint by repository and repair
  fingerprint to avoid leakage.
- Include negative examples: malformed outputs, over-broad patches, secret
  leakage attempts, path escapes, and environment failures that should not
  receive a source-code repair.
- Evaluate safety and schema compliance separately from build success.
- Do not deploy a fine-tuned model unless it meets baseline quality and does
  not regress on security, cost, latency, or false-positive rates.
- Retain a rollback path to the previously approved model and prompt.

### 19.6 Evaluation requirements

Evaluate every candidate model/prompt pipeline on a fixed, versioned benchmark
before it becomes the default. The benchmark must include realistic stale
repository cases and purpose-built fixtures for each safety gate.

Measure at minimum:

- valid-response rate and invalid-response rate;
- sandbox build-pass rate;
- full-test-pass rate when available;
- minimality of change and unrelated-file change rate;
- secret-scrubbing coverage and leakage rate;
- path-validation, host-write, and sandbox-policy violations;
- environment-failure classification accuracy;
- mean/percentile attempts, latency, tokens, and estimated cost; and
- consensus agreement and disagreement outcomes.

Report the benchmark commit/fixture versions, provider/model versions, sample
size, exclusions, and known sources of drift. Never present projected results
as a completed live evaluation.

### 19.7 Release gates

An AI/ML pipeline release requires all of the following:

1. Code review of provider, prompt, schema, scrubber, and approval-gate changes.
2. `npm run build` and `npm test` passing.
3. Versioned benchmark results meeting documented acceptance thresholds.
4. No regression in secret handling, sandbox boundaries, host-write controls,
   malformed-output handling, or path validation.
5. A rollback configuration and an owner for monitoring the deployment.
6. Updated documentation describing model limits and verification scope.

If a release changes a security-critical path, require an explicit security
review and adversarial tests before rollout.

### 19.8 Runtime monitoring and rollback

Collect only scrubbed, privacy-safe operational metrics. Monitor success rate,
invalid response rate, repeated-error rate, safety-gate failures, monitor
violations, latency, token use, and cost. Alert on material regressions and
unexpected changes in any safety metric.

Immediately disable or roll back a model/prompt configuration when it causes a
suspected secret exposure, host write without approval, sandbox-boundary
failure, meaningful increase in unsafe proposals, or a sustained degradation
past the documented threshold. Preserve scrubbed evidence, investigate, and
re-evaluate before re-enabling it.

### 19.9 Human oversight and accountability

Assign named ownership for pipeline configuration, data governance, evaluation,
and incident response. The human operator retains final authority over host
changes. Automation may recommend, verify, and report; it may not convert a
model proposal into a host modification without the approval gate in Section 13.
