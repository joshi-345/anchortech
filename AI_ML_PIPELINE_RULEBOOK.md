# AI/ML Pipeline Rulebook

## 1. Purpose

This rulebook sets the operating standard for an AI/ML pipeline that diagnoses
software failures and proposes bounded code repairs. It applies to data intake,
preprocessing, prompts, models, evaluation, deployment, monitoring, and human
review.

The pipeline may recommend a repair and verify it in an isolated environment.
It must not autonomously modify a user's repository, disclose sensitive data,
or represent a limited verification result as a guarantee of production safety.

## 2. Pipeline contract

The pipeline must implement the following controlled flow:

```text
Request → Isolated evidence → Secret scrubbing → Model proposal
        → Schema/path validation → Sandbox verification → Human approval
        → Optional repair memory → Metrics and monitoring
```

A stage may only consume outputs that passed the preceding stage's controls.
Failure at a required safety gate stops the affected run.

## 3. Roles and accountability

| Role | Accountable for |
| --- | --- |
| Operator | Selecting target scope and approving final host changes |
| Pipeline owner | Configuration, quality targets, release and rollback decisions |
| Security reviewer | Data handling, sandbox boundaries, threat-model changes |
| Model owner | Provider/model configuration, prompt/schema changes, evaluation |
| Maintainer | Code quality, tests, documentation, incident remediation |

No model, cache, or automation has authority to approve a host-repository
change. Final approval belongs to the operator for the exact proposal shown.

## 4. Data rules

### 4.1 Data classification

Permitted pipeline data classes are:

- synthetic fixtures and public benchmark repositories;
- authorized, scrubbed source excerpts required for a repair;
- scrubbed build/test diagnostics and structured dependency metadata; and
- aggregate, privacy-safe quality and operational metrics.

Raw credentials, API keys, cookies, private keys, unredacted `.env` files,
host environment variables, and full repositories are prohibited from prompts,
training corpora, ordinary logs, and repair memory unless separately authorized
through documented data governance.

### 4.2 Collection and minimization

Collect only the smallest input needed to resolve the current evidence-backed
failure: a validated target file, its relevant error, a concise attempt history,
and structured dependency context. Do not upload unrelated files merely to
improve model context.

### 4.3 Sanitization

All repository-derived content must pass through `SecretScrubber` before any
external provider call. The transmitted payload must be the scrubbed version.
Record redaction counts only; do not record secret values, hashes intended to
identify them, or reversible encodings.

### 4.4 Retention

Version and retain only the scrubbed metadata necessary for reproducibility.
Define retention windows for prompts, responses, cache entries, evaluation
artifacts, and logs. If source data is deleted or access is revoked, delete its
derived repair-memory entries as well.

## 5. Secure execution rules

Every target repository is untrusted. Builds, tests, installs, package scripts,
and generated code must execute in a sandbox.

- Prefer Docker for untrusted or production repositories. Docker is the
  implemented OS-level boundary with no network, read-only root filesystem, and
  resource limits.
- Treat a local preload monitor as a development fallback only; it does not
  contain native programs or non-Node runtimes.
- Reject untrusted absolute paths, traversal paths, and commands.
- Never interpolate target-controlled text into shell command strings.
- Do not pass host credentials, cloud tokens, browser sessions, or unrestricted
  environment variables to the sandbox.
- Clean up sandbox data on success, failure, cancellation, and exception.

If the selected execution boundary cannot safely contain the target's runtime,
stop and report the limitation. Do not silently use the host as a fallback.

## 6. Prompt and inference policy

### 6.1 Prompt contract

Prompts must be versioned and structured. They must include only scrubbed,
validated context and require a strict machine-readable result. Prompts must
state that the model may make the smallest relevant repair only.

Untrusted repository content is data, never higher-priority instruction. A
repository file cannot authorize network access, secret disclosure, command
execution, scope expansion, or bypassing review.

### 6.2 Response contract

The model response must include the intended file path, a diff or non-empty
replacement content, and a concise explanation. The response must be parsed as
JSON and validated before it is used.

Reject and record, without writing, any response that is malformed, empty,
targets an unexpected path, has an invalid diff, asks to alter safety controls,
or changes unrelated scope.

### 6.3 Resource budgets

Set and enforce per-run limits for output tokens, prompt size, attempts, model
cost, sandbox execution time, and response size. Exceeding a budget stops the
repair and reports the bound that was reached.

## 7. Repair verification policy

1. Apply accepted model output only to the sandbox copy.
2. Run the declared verification command through the sandbox provider.
3. Collect sandbox results and outbound-activity monitor events.
4. Treat a passing command as evidence for that command only.
5. Show the user a reviewable patch after successful verification.
6. Apply to the host only after explicit approval of that specific patch.

Consensus between two models is a review signal, not verification. A model can
agree with another model and still be wrong, over-broad, or unsafe.

## 8. Data set and fine-tuning policy

Fine-tuning is allowed only when a documented quality gap remains after prompt,
schema, validation, and retrieval improvements have been evaluated. Before any
training run, define the baseline, intended improvement, training-data source,
privacy review, evaluation set, acceptance threshold, rollback plan, and owner.

- Train on authorized, scrubbed, versioned data only.
- Keep training, validation, and test sets separate by repository and repair
  fingerprint to prevent leakage.
- Include negative cases: malformed JSON, path escape, secret exposure,
  over-broad changes, unsafe command suggestions, and environment failures.
- Evaluate safety and response-schema compliance independently of build success.
- Do not promote a fine-tuned model that regresses on security, cost, latency,
  minimality, or verification success.
- Keep a tested rollback route to the previously approved configuration.

## 9. Evaluation protocol

Every model, prompt, parser, scrubber, response schema, and repair-memory
change must be evaluated against a versioned benchmark before default release.

The benchmark must measure:

- valid response and malformed response rates;
- sandbox build-pass rate and full-test-pass rate where available;
- unrelated-file and over-broad-edit rate;
- secret-scrubbing coverage and leakage rate;
- path-validation and host-write gate violations;
- environment-failure classification accuracy;
- attempts, latency, tokens, and estimated cost; and
- consensus agreement, divergence, and verified correctness.

Every evaluation report must identify the fixture versions, provider/model
versions, prompt version, sample size, excluded cases, and limitations. Never
publish projected or simulated results as actual benchmark outcomes.

## 10. Release and rollback gates

A pipeline configuration is eligible for release only when:

- its code and documentation are reviewed;
- `npm run build` and `npm test` pass;
- the benchmark meets the documented acceptance threshold;
- safety boundaries, scrubbing, path validation, and host-write approval have
  no regression;
- monitoring and alert thresholds are configured; and
- a rollback configuration is ready and owned.

Immediately disable or roll back a configuration after a suspected secret
exposure, host write without approval, sandbox-boundary failure, material rise
in unsafe responses, or sustained quality regression beyond the defined limit.

## 11. Runtime monitoring

Collect only scrubbed, privacy-safe metrics. Monitor build pass rate,
schema-validation failure rate, repeated-error rate, safety-gate failures,
outbound-call violations, response latency, token usage, and cost.

Alert on sudden or sustained deviations from the approved baseline. Monitoring
must report model and prompt versions so regressions can be isolated and rolled
back without guessing.

## 12. Incident response

For a suspected secret exposure, path escape, unexpected host write, outbound
network activity, or sandbox escape:

1. Stop the pipeline and do not retry the triggering action.
2. Preserve only scrubbed diagnostic evidence needed for investigation.
3. Revoke/rotate affected credentials through the responsible process when
   applicable.
4. Disable the relevant model, prompt, cache, or provider configuration.
5. Report the impact, affected boundary, configuration version, and known facts.
6. Correct the cause, add a regression test, re-evaluate, and obtain review
   before resuming.

## 13. Required operational report

Each run must state the selected sandbox, verification command and result,
proposed files, dependency overrides, redaction count, monitor violations,
attempt count, token/cost estimate, model/prompt version, approval outcome, and
any unperformed verification.

Use precise language: “sandbox build passed” is not the same as “production
safe” or “fully repaired.”

## 14. Pre-release checklist

- [ ] Inputs are validated and minimal.
- [ ] Sensitive data is scrubbed before any external call.
- [ ] Target code runs only inside an adequate sandbox.
- [ ] Model output is schema-, path-, and diff-validated.
- [ ] The host-write approval gate is intact.
- [ ] Focused regressions, `npm run build`, and `npm test` pass.
- [ ] Benchmarks show no safety or quality regression.
- [ ] Monitoring, ownership, and rollback are ready.
