# P.U.C.M. / P.A.E.M. — Autonomous Development Architecture

Status: initial controlled implementation. Do not describe the system as fully autonomous until the activation prerequisites and acceptance gates below pass.

## Hierarchy

| Layer | Formal name | English name | Responsibility |
|---|---|---|---|
| Upper control / integration | 永久統合統制マトリックス (P.U.C.M.) | Perpetual Unified Control Matrix | Observe CI completion, identify eligible P.A.E.M. PRs, independently audit changes, enforce merge invariants, and integrate only approved changes |
| Lower execution / evolution | 永久自律進化マトリックス (P.A.E.M.) | Perpetual Autonomous Evolution Matrix | Observe → Analyze → Plan → Develop → Verify → Evaluate → Improve |

## Runtime cycle

P.A.E.M. is scheduled every 15 minutes and can also be started manually. Each run:
1. Collects the current main SHA, up to 100 recent PRs across states (plus an open-PR view), up to 100 open issues, and the latest 30 workflow runs.
2. Gives the bounded snapshot and repository checkout to Codex.
3. Requests one evidence-based, narrowly scoped engineering change.
4. Rejects changes outside the allowlist, changes larger than 12 files / 1,000 changed lines, and binary/generated changes.
5. Runs the Python and JavaScript regression suites.
6. Publishes a draft PR using a dedicated repository token.

P.U.C.M. reacts to completion of the existing PStudio checks workflow. It only considers a PR whose head SHA exactly matches the successful CI run, whose branch starts with paem/, and whose base is main. It performs an independent read-only Codex review, then checks the CI run, PR head, repository, mergeability, changed paths, and change-size limits before squash-merging.

## Required repository secrets

The workflows are deliberately fail-closed when either secret is absent.

- OPENAI_API_KEY: an API key for the Codex GitHub Action. API usage is billed separately from a ChatGPT subscription; configuring this secret can create recurring API charges because P.A.E.M. runs on a schedule. Without this secret, the workflows remain inactive. Do not create a paid API setup or add billing without a parent/guardian's help and approval.
- PAEM_GITHUB_TOKEN: a fine-grained repository token with Contents (read/write), Pull requests (read/write), Issues (read), and Actions (read) permissions. It is used only by the observation/publish/integration steps, never passed to the Codex process.

Create these as GitHub repository Actions secrets. Optional repository Actions variables PAEM_PAUSED=true and PUCM_PAUSED=true stop the corresponding layer without deleting configuration; omit or set them to false to resume. Never place tokens in source files, issue bodies, workflow inputs, or chat messages. A GitHub App installation token can replace a long-lived personal token in a later hardening phase.

## Safety invariants

- The agent receives no GitHub token and no write-capable network access. Codex runs as a dedicated unprivileged guest account with a scoped workspace permission profile; later workflow steps retain the runner account and do not inherit irreversible sudo removal.
- P.A.E.M. cannot edit .github workflows, automation scripts, dependency manifests, deployment files, or its own policy.
- P.A.E.M. creates draft PRs; it cannot push to main or merge.
- P.U.C.M. audits only the exact PR head that passed the PStudio checks workflow.
- Only P.A.E.M.-namespace PRs can be merged by this controller. Existing human PRs are never auto-merged.
- CI failure, missing credentials, unknown mergeability, branch mismatch, protected-path changes, oversized diffs, review rejection, or API errors stop integration.
- No force-push, conflict bypass, required-check bypass, or automatic resolution of ambiguous conflicts is allowed.
- A failed or uncertain gate is a stop condition, not a reason to weaken a test.

## Important current limitations

1. Codex runs under a dedicated guest account following the official unprivileged-user pattern, so the workflow can safely continue with validation and publication after the agent step. This first implementation uses Codex's engineering agent for bounded task selection and code changes. The learning log is an evidence-based experience store, not a trained policy. PACF's deep reinforcement learning is not implemented or trained here. A real DRL policy requires a defined state/action/reward model, reproducible offline evaluation, held-out validation, and protection against reward hacking.
2. The initial cycle is scheduled every 15 minutes, not a continuously running process. GitHub Actions starts independent cloud jobs and persists state in GitHub.
3. P.U.C.M. has a separate scheduled conflict-remediation worker. It attempts a normal non-force merge of main into an eligible paem/ branch, and uses a network-isolated Codex worker only for recorded conflict paths. It refuses protected paths, binary conflicts, unresolved markers, unrelated edits, failed tests, and force-pushes. If a conflict cannot be resolved safely, the PR remains unmerged.
4. Automatic integration depends on repository token permissions and repository rules. If branch protection requires a human approval, the merge command will fail rather than bypass it.
5. A green CI and model review do not prove real-device GPU behavior, production safety, or commercial readiness. Existing release gates remain authoritative.
6. GitHub-hosted runners and model API usage have quotas and costs. The 15-minute schedule can create recurring usage after secrets are configured.

## Activation and acceptance

After the two repository secrets and the two enable variables are configured:
- Run P.A.E.M. manually once and confirm it observes the repository without leaking credentials.
- Confirm it creates at most one bounded draft PR.
- Confirm PStudio checks run on the PR head.
- Confirm P.U.C.M. reviews the exact PR diff and rejects a deliberately failing or out-of-scope test case in a controlled test repository.
- Confirm only a successful, clean, approved P.A.E.M. PR is integrated.
- Confirm a human-created PR, a failing CI run, a conflicted branch, and a modified workflow are never auto-merged.
- Confirm a main push CI run completes after integration.
- Confirm the PAEM_PAUSED and PUCM_PAUSED stop switches before leaving the schedule enabled. Review API and runner usage regularly; this initial version does not yet enforce a monetary daily budget.

Until these checks pass, the implementation is an installed but not yet production-activated autonomous-development foundation.
