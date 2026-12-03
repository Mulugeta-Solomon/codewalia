# codewalia: research and build plan (condensed)

As of 2026-12-03, revised the same day after a design review. This is the short form of the plan. The design that follows from it is `docs/spec.md`, which lists what the review changed.

## Core bet

A precision-first PR reviewer: agentic finders and an independent verifier on another model vendor, with an evaluation harness built before anything else. It is open source, you host it yourself with your own model keys, and its scores can be reproduced by anyone. Repos are on GitHub. First languages: Python (FastAPI) and TypeScript.

## What the research found

- CodeRabbit, Claude Code Review, Cursor Bugbot and Uber uReview share one shape: gather context, find candidates, verify in a separate step, rank, post. The shape is therefore not what sets a reviewer apart.
- Noise is the main failure mode. Greptile cut nitpicks only by embedding comments and filtering those similar to downvoted ones; prompting and LLM severity scores failed.
- Vendor benchmarks contradict each other. Martian Code Review Bench is the independent one; its offline set (50 PRs, 173 golden comments by its README) is open source under MIT. ReviewBench, from GitHub and Microsoft, is a second open set (219 PRs, with a 25-PR test set).
- Reported Martian scores disagree by source. The original research recorded top scores of roughly 60 to 66% F1 and 73 to 76% precision. A third-party copy of the leaderboard read on 2026-12-03, undated, shows a best precision of 67%. Neither has been checked against Martian's own page.
- Bigger models are not automatically better at review; accuracy collapses on large diffs; synthetic bugs inflate scores.
- AI reviewers running in CI were hijacked through PR titles and comments in 2026: the agents had a shell and secrets in the same environment. All PR content is untrusted data.
- Of three open-source reviewers checked on 2026-12-03 (PR-Agent, Kodus, QuickReview), none is shown to combine a per-finding verifier, a second vendor and a public, reproducible eval.

## Design principles

1. Precision before recall; cap comments per PR.
2. A separate verifier gates every finding; evidence (file and line) or it is dropped.
3. Context beats model size: follow callers, tests, history.
4. Deterministic tools do deterministic work (linters, types, SAST, secrets).
5. Style nits off by default.
6. Measure outcomes; no change ships without a harness run, and no harness result is believed beyond what its sample size supports.
7. Split large diffs.
8. The PR is hostile input: read-only token, no secrets within the model's reach, rules read from the base branch only.

## Pipeline

1 Trigger (Action, GitHub App webhook or `@codewalia review`) → 2 Prepare (clone at head SHA, skip by path rule) → 3 Static tools → 4 Context (rules, PR intent, callers, learnings) → 5 Find (agents, read-only tools) → 6 Verify (independent, per finding) → 7 Rank (dedupe, severity, nit filter, cap) → 8 Post (summary, inline, check run) → 9 Learn (labels, reactions, replies, fixed before merge).

## Decisions

- **Language:** TypeScript for the CLI, the agent loop, the Action and the Worker.
- **Delivery:** the CLI first, then a GitHub Action for a repo's own branches, then a GitHub App on Cloudflare (Workers, Workflows, D1, R2, one Sandbox container per review) for any PR.
- **Models:** Claude and OpenAI, finder and verifier on different vendors. No third model until the harness shows a use for one.
- **Billing:** own provider keys. The CLI and the Action read them from the environment; the App stores them on Cloudflare AI Gateway. No Unified Billing.
- **Agent harness:** our own small loop on the AI SDK behind a `Reviewer` interface.
- **Quality targets:** precision at least 70% and recall at least 50% on the golden set; at least 60% of posted comments labelled valid and worth acting on, on live PRs; median of 3 or fewer comments per PR. The 70% figure is to be re-read against the leaderboard once the first baseline exists.
- **Budget:** $1 per standard review, $3 per deep review, $5 per smoke eval run, $25 per full eval run, $100 a month while building, alert at $80.
- **Licence:** Apache-2.0.
- **Name:** codewalia. The CLI installs as `codewalia` with `walia` as an alias. The GitHub App is registered as `codewalia-review`, because the GitHub handle `codewalia` belongs to someone else.

## Roadmap (gated, no dates)

| Phase | Builds | Gate to pass |
| --- | --- | --- |
| 0 | Eval harness and CLI | First the harness is trusted on a single-pass baseline; then baseline precision and recall are recorded |
| 1a | Action mode: codewalia reviews its own repo's PRs | Labelled precision on live PRs reaches target |
| 1b | GitHub App MVP on Cloudflare: one finder, one verifier, on the maintainer's repos | The same reviewer and the same metric, through the App, with no credential inside the sandbox |
| 2 | Context, static tools, proof by execution, second finder in deep mode, ReviewBench in full | Cross-file bugs caught with no precision drop |
| 3 | Specialist agents, feedback store, learned nit filter, self-tuning gates, findings become rules | Precision holds in daily use |

Phases 0 and 1 are planned in detail. Later phases are planned after the Phase 1 gates.

## Still open

- A trademark check for the name.
