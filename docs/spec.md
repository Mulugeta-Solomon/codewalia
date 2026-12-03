# codewalia: design spec

> This file is the design source of truth. It began as a snapshot of doc revision 28 (exported 2026-12-03) and was revised the same day after a design review; the revisions are listed in [Changes since revision 28](#changes-since-revision-28). Where it differs from the maintainer's original document, this file wins.

Dec 3, 2026 · @Mulugeta Abate

## Scope

This spec covers what gets built in Phase 0 (eval harness and CLI) and Phase 1 (GitHub App MVP), in enough detail to start coding. It is version 0.1: interfaces and limits here are starting points to be tuned by the eval harness.

It builds on the decisions in the research and build plan, condensed in [`docs/plan.md`](plan.md):

| Decision | Settled as |
| --- | --- |
| Language | TypeScript for the Worker, the agent loop and the CLI |
| What it is | An open-source reviewer you host yourself with your own model keys, with scores anyone can reproduce |
| Hosting | The CLI and a GitHub Action first; then a GitHub App on Cloudflare, on the maintainer's own Workers Paid plan |
| Models | Claude and OpenAI, finder and verifier on different vendors. No third model in Phases 0 and 1 |
| Model billing | Own provider keys: read from the environment by the CLI and the Action, stored on AI Gateway by the App |
| Code host | GitHub |
| Sandbox | One Cloudflare Sandbox container per review, in the App |
| Budget | $1 per standard review, $3 per deep review, $100 a month while building |

Out of scope for now: specialist agents per dimension, the learned nit filter, incremental re-review, merge gating, and a prose walkthrough of each PR. Those are Phases 2 and 3.

## Where codewalia goes further

codewalia keeps what the strongest reviewers already do and adds seven mechanisms that none of them publish as a set. Each one is a hypothesis: it stays only if the harness shows a gain it can tell from noise (see "Comparing two runs" under [Eval harness](#eval-harness)) at a cost inside the budget.

| Mechanism | Builds on | What codewalia adds | Kept if |
| --- | --- | --- | --- |
| Mechanical evidence check (Phase 1) | The plan's evidence rule | Before any verifier call, plain code checks that every quoted excerpt exists at the cited file and lines on the head SHA. A candidate that fails is dropped at zero model cost. | Precision rises with no loss of recall |
| Cross-vendor refutation (Phase 1) | Uber's result that a grader from another vendor works best (plan sources) | The verifier always runs on the vendor that did not propose the finding, and its job is to refute the claim, not to confirm it. | Finder plus verifier beats finder alone on F1, and the cross-vendor verifier beats a same-vendor one on the same candidates |
| Proof by execution (Phase 2) | [Greptile TREX](https://www.greptile.com/blog/trex), which runs the PR branch in a sandbox and reports about 20% more bugs caught | The verifier may write and run one failing test for a specific claim, in a sealed sandbox. The comment is labelled reproduced, with the test attached, or reasoned. | Reproduced findings reach 90% precision |
| Two finders in deep mode (Phase 2) | The multi-model ensemble in [GitHub's ReviewBench write-up](https://github.blog/ai-and-ml/github-copilot/reviewbench-an-open-benchmark-for-ai-code-review/), which raised precision and recall together | Deep mode adds a second finder on the other vendor. Candidates are merged, then each is verified by the vendor that did not propose it. | Recall gained per dollar beats one stronger model |
| Self-tuning category gates (Phase 3) | Uber's per-category thresholds, and [Qodo](https://www.qodo.ai/glossary/what-is-pr-history-aware-code-review/) switching off rules whose findings are rarely fixed | Each repo and category has its own posting threshold. A category whose address rate stays under 30% across its last 20 findings drops to summary-only by itself, and returns when it recovers. | Address rate rises while comments per PR fall |
| Findings become rules (Phase 3) | [Qodo Rule Miner](https://docs.qodo.ai/governance/rule-enforcement/rule-miner), which turns repeated, accepted review feedback into rules | When the same confirmed finding recurs three times, codewalia opens a PR adding an ast-grep rule to `.codewalia/rules/`. Once you merge it, the check runs in the static step: deterministic and free. | The rule scores 95% precision on past PRs before it is proposed |
| Missed bugs feed the eval set (Phase 2) | ReviewBench, which builds part of its golden set from author follow-up commits | When a fix or revert lands on lines codewalia reviewed without comment, the PR is queued for `walia eval add`, and you confirm it. | The private set reaches 30 cases by the end of Phase 3 |

The numbers in the table are starting values for the harness to tune.

Every posted comment also shows its trail: the evidence lines, which vendor verified it, and whether it was reproduced or reasoned. A reader can then judge a comment without trusting the tool.

Two published lessons limit the ambition. [Greptile found](https://greptile.com/blog/trex-code-execution) that a standalone agent generating tests did not surface bugs, so execution here only tests a claim the finder already made. A 2026 study in the plan's sources found a single cheap pass beating a larger model, so the simple baselines stay in every comparison.

## System overview

The reviewer is one platform-neutral library, `core`, delivered three ways in this order: a CLI (Phase 0), a GitHub Action for a repo's own branches (Phase 1a), and a GitHub App on Cloudflare for any PR, forks included (Phase 1b). This section describes the App, which is the only one with moving parts; the Action is in [Action mode](#action-mode-phase-1a).

The App is one Worker, one Workflow and one Sandbox class on Cloudflare, with AI Gateway in front of the model providers and D1 behind for state.

Diagram (text form): GitHub sends a webhook to the **Worker**, which starts one **Workflow** per review. The Workflow drives the **Sandbox** (clone and read-only tools), calls models through **AI Gateway** (Anthropic, OpenAI), writes state to **D1** and transcripts to **R2**, and posts the review back to GitHub. On Cloudflare: Worker, Workflow, Sandbox, D1/R2. Outside: GitHub, Anthropic, OpenAI.

The Workflow holds the tokens and makes every model call; the sandbox holds the code and has no credentials, and its only way out is a GitHub clone with the token added outside the container.

| Component | Job | Notes |
| --- | --- | --- |
| Worker | Receive and verify GitHub webhooks, start a Workflow | Stateless; answers within the webhook timeout |
| Workflow | Run the review as durable steps, call models, post the result | Each step retries on failure; step results are capped at 1 MiB, so large data stays in the sandbox or R2 |
| Sandbox | Hold the clone and run read-only tools | One container per review, destroyed afterwards |
| AI Gateway | Route model calls with your stored keys; log and rate-limit | One gateway, `codewalia`, with authentication on and "Require provider credentials" on |
| Workers AI | Not used in Phases 0 and 1; embeddings in Phase 3 | |
| D1 | Reviews, findings, feedback, cost ledger | R2 holds transcripts if you keep them |

In Phase 0 none of this is deployed and no Cloudflare account is needed: the CLI runs the same reviewer code on your laptop, with a local checkout standing in for the sandbox and the providers called directly with keys from the environment.

## Review lifecycle

A review is one Cloudflare Workflow instance, so every step is retried on failure and never runs twice once it has succeeded.

The instance ID is `{repo_id}-{pr_number}-{head_sha}`. A second webhook for the same commit cannot start a second review.

| # | Step | Runs in | What it does |
| --- | --- | --- | --- |
| 1 | `receive` | Worker | Verify the `X-Hub-Signature-256` header, ignore unhandled events and drafts, insert a `reviews` row, start the Workflow, return 202. |
| 2 | `check-start` | Workflow | Create the `codewalia` check run on the head commit with status `in_progress`. |
| 3 | `prepare` | Workflow and Sandbox | Mint a repo-scoped, read-only installation token. Clone at the head SHA with enough history to reach the merge base. Compute the diff. Drop lock files, generated code and vendored paths. |
| 4 | `triage` | Workflow | Plain code, no model. Docs-only and lockfile-only PRs are skipped with a note, by path rules. Depth is `standard` unless the repo config or a `review deep` command says otherwise. |
| 5 | `context` | Workflow | Read `.codewalia/` from the base branch through the GitHub API. Collect the PR title, body and linked issue as quoted, untrusted data. |
| 6 | `find` | Workflow, tools in Sandbox | Run the finder agent loop. Output: a list of candidate findings. |
| 7 | `verify` | Workflow, tools in Sandbox | One verifier call per candidate, in parallel, each in a fresh context. Output: confirmed, refuted or unsure. |
| 8 | `rank` | Workflow | Keep confirmed findings, merge duplicates, apply the comment cap and the category filter. |
| 9 | `post` | Workflow | Create one PR review with inline comments, then complete the check run. The review body lists the findings kept for the summary and anything skipped or cut short. |
| 10 | `record` | Workflow | Write findings, token usage and cost to D1. Destroy the sandbox. |

Rules that cut across steps:

- **Step results stay small.** A step returns IDs and counts, not diffs or transcripts, because a step result is capped at 1 MiB. The diff lives in the sandbox; transcripts go to R2.
- **`post` is the only step with side effects on GitHub** apart from the check run, and it runs once.
- **Budget stop.** If the review hits its cost cap during `find`, the loop stops, what exists is verified, and the review is posted with a note saying it was cut short.
- **Failure.** If a step exhausts its retries, the check run completes as `neutral` with the reason, and the sandbox is destroyed.
- **Target.** A standard review should post within five minutes of the webhook. This is a goal to measure against, not a guarantee.

## Data model

Everything the pipeline produces is a `Finding`, and the finder, the verifier, the poster and the eval scorer all read the same shape.

```ts
type Severity = "low" | "medium" | "high" | "critical";
type Category =
  | "bug" | "security" | "concurrency" | "data" | "api"
  | "perf" | "test_gap" | "doc_defect" | "style";

interface Evidence {
  file: string;        // repo-relative path
  startLine: number;
  endLine: number;
  excerpt: string;     // the lines quoted, or command output
}

interface Finding {
  id: string;          // random, one per candidate per run; set by code
  fingerprint: string; // hash of file + category + the quoted code; set by code
  file: string;
  startLine: number;   // line numbers in the head version
  endLine: number;
  inDiff: boolean;     // computed from the diff, never reported by the model
  severity: Severity;
  category: Category;
  title: string;       // one line
  claim: string;       // what is wrong and why it matters
  evidence: Evidence[]; // at least one, or the finding is rejected
  suggestion?: string; // replacement text for a GitHub suggestion block
  confidence: number;  // finder's own estimate, 0 to 1
  source: "finder" | "static";
  verdict?: "confirmed" | "refuted" | "unsure";
  verifierNote?: string;
}
```

Severity and category use the Martian benchmark's own labels, so harness scores need no mapping. `critical` is what the plan called a blocker.

**Identity.** The model writes the claim, and two runs word the same bug differently, so nothing stable can be hashed from the claim. A finding therefore has two identifiers, both set by code:

- `id` names one candidate in one run. It ties a posted comment to its row and its feedback.
- `fingerprint` is a hash of the file, the category and the quoted code of the first evidence item, with whitespace normalised. It is the same whenever the same code is cited for the same kind of problem, whatever the wording.

Two findings count as the same when their fingerprints are equal, or when they share a file and a category and their line ranges overlap. That rule merges duplicates inside a run and stops a comment being posted twice across runs on the same commit. A repeat that is both reworded and anchored on different lines after a push can still get through; closing that gap needs line mapping and a semantic match, which arrive with incremental re-review in Phase 2.

D1 tables:

| Table | Key columns | Purpose |
| --- | --- | --- |
| `reviews` | id, repo, pr\_number, head\_sha, depth, status, started\_at, finished\_at, cost\_usd | One row per review run |
| `findings` | id, review\_id, the `Finding` fields, posted, github\_comment\_id | Every candidate, including refuted ones |
| `feedback` | finding\_id, kind (label, reaction, reply, fixed\_before\_merge), value, at | Outcomes: the maintainer's label on each comment, and later the address rate and the nit filter |
| `model_calls` | review\_id, role, model, input\_tokens, cached\_tokens, output\_tokens, cost\_usd, ms | The cost ledger behind every budget check |
| `eval_runs` | id, dataset, config\_hash, precision, recall, f1, cost\_usd, at | One row per harness run, so changes can be compared |

Refuted candidates are kept on purpose: they are the training signal for tuning the finder prompt.

Phase 2 adds a `proof` field to `Finding`, set to `reproduced` or `reasoned`.

## Agent loop and tools

The reviewer is two small agent loops, a finder and a verifier, written once against a `Workspace` interface so the same code runs in the local CLI and in the Cloudflare Sandbox.

```ts
// Where tools run: a local checkout in the CLI, a Sandbox on Cloudflare.
interface Workspace {
  exec(argv: string[], opts?: { cwd?: string; timeoutMs?: number }):
    Promise<{ stdout: string; stderr: string; exitCode: number }>;
  readFile(path: string): Promise<string>;
}

interface ReviewInput {
  repo: string; baseSha: string; headSha: string;
  diff: DiffFile[];          // parsed hunks, filtered
  rules: string;             // .codewalia/rules.md from the base branch
  intent: { title: string; body: string; issue?: string }; // untrusted
  depth: "standard" | "deep";
}

interface Reviewer {
  // candidates, plus why the run ended: done, step limit or budget
  find(input: ReviewInput, ws: Workspace, budget: Budget): Promise<FindResult>;
  verify(candidate: Finding, input: ReviewInput, ws: Workspace, budget: Budget):
    Promise<{ verdict: "confirmed" | "refuted" | "unsure"; note: string }>;
}
```

Both loops use the AI SDK's `ToolLoopAgent`. Its default stop is 20 steps, so the limit is always set explicitly, together with a custom stop condition that fires when the budget is spent.

**Tools.** All read-only. The model supplies arguments; the tool builds the command as an argument array, so no model-written string reaches a shell.

| Tool | Arguments | Backed by | Limit |
| --- | --- | --- | --- |
| `read_file` | path, start line, end line | `readFile` | 400 lines per call |
| `search` | regex, optional path glob | ripgrep | 100 matches |
| `find_symbol` | name, kind | ast-grep | 50 matches |
| `list_dir` | path | ripgrep file listing | 200 entries |
| `diff_for` | file | parsed diff in memory | one file |
| `git_log` | path, count | `git log` | 20 commits |
| `git_show` | commit, path | `git show` | 400 lines |
| `report_finding` | the `Finding` fields | appends to the candidate list | 15 candidates |

Paths are resolved and rejected if they leave the repo root. Paths matching the review's ignore globs are refused by the file tools and left out of search results, so text the diff filter dropped cannot come back in through a tool. Findings are reported through a tool call, not a final JSON blob, so a loop that is cut short still returns what it found. `report_finding` takes the model's fields and sets `id`, `fingerprint`, `inDiff` and `source` itself.

**Finder contract.**

- Input: the filtered diff, the repo rules, and the PR intent wrapped as quoted data.
- Told to investigate anything suspicious and err toward reporting. Cursor found an agentic reviewer became too cautious until its prompts were made more aggressive; the verifier is what keeps precision.
- Every finding must cite evidence it read through a tool in this run.
- No style findings unless the repo rules ask for them.
- Step limit: 30 for standard, 60 for deep.
- Diffs over 400 changed lines are split into file groups, each with its own finder run sharing one budget. The threshold is a starting value for the harness to tune.

**Verifier contract.**

- Runs on a different vendor from the finder.
- Input: one candidate, the relevant hunk, and the same read tools. It never sees the finder's reasoning, only the claim and evidence.
- Told to try to refute the claim by reading the code, then return a structured verdict with a one-paragraph note.
- Step limit: 10. `unsure` is stored but not posted.

**Evidence check.** Before the verifier runs, plain code reads each cited file at the head SHA and confirms the excerpt sits at the stated lines. A candidate that fails is recorded as refuted with the note `evidence mismatch` and costs no model call.

**Deep mode.** A second finder runs on GPT-6.2 Sol with the same tools and limits. Candidates from both finders are merged by file, line range and claim. Each is then verified by the vendor that did not propose it; a candidate both finders reported is verified once, by the default verifier.

The system prompt, rules and diff form a stable prefix across steps, so provider prompt caching applies to most input tokens.

## Model routing

Model calls reach Anthropic and OpenAI by one of two routes, chosen by configuration and hidden behind one function in the `models` package:

| Route | Used by | Where the keys are |
| --- | --- | --- |
| Direct | The CLI, the eval harness and the Action. The default. | `ANTHROPIC_API_KEY` and `OPENAI_API_KEY` in the environment. Read in one place, never logged, never written to disk, never taken as a command-line argument. |
| Gateway | The App on Cloudflare (Phase 1b) | Stored on an authenticated AI Gateway named `codewalia`. The Worker never holds a provider key. |

The direct route is what lets anyone with two API keys run `walia review` and reproduce a score, with no Cloudflare account.

| Role | Starting model | Model ID | List price per 1M tokens, in / cached in / out |
| --- | --- | --- | --- |
| Finder | Claude Sonnet 5.5 | `claude-sonnet-5-5` | $2 / $0.10 / $10 |
| Verifier | GPT-6.2 Sol | `gpt-6.2-sol` | $2 / $0.10 / $10 |
| Second finder in deep mode | GPT-6.2 Sol | `gpt-6.2-sol` | $2 / $0.10 / $10 |
| Eval judge | GPT-6.1 Terra | `gpt-6.1-terra` | $1 / $0.05 / $5 |
| Embeddings (Phase 3) | EmbeddingGemma on Workers AI | `@cf/google/embeddinggemma-2` | $0.0017 / none |

Prices are from the [Workers AI](https://developers.cloudflare.com/workers-ai/platform/pricing/), [Claude](https://platform.claude.com/docs/en/about-claude/pricing) and [OpenAI](https://developers.openai.com/api/docs/pricing.md) pricing pages on 3 December 2026. Both OpenAI models cost more above 272,000 input tokens in one request. No request is expected to be that large, but a 60-step loop grows, so the price table carries the higher tier, the pricer applies it per call, and the first live runs report the largest request seen.

There is no triage model in Phases 0 and 1. Skipping is a path rule and depth comes from config, so a third vendor would add a model, a price row and a failure mode for a saving of about a cent a review. A cheap model returns only if the harness shows a use for one.

These are starting assignments. The harness runs four pairings:

| Pairing | Finder | Verifier | Purpose |
| --- | --- | --- | --- |
| `claude-finds` | Claude | GPT | The default |
| `gpt-finds` | GPT | Claude | Which vendor should find? |
| `claude-only` | Claude | Claude | Control: does crossing vendors add anything? |
| `gpt-only` | GPT | GPT | The same control for the other pairing |

The two same-vendor pairings exist only in the eval harness. The CLI's `review` command, the Action and the App refuse them. The judge is pinned: changing it means re-running the baseline.

**Gateway setup (Phase 1b).**

- Store one key per provider under the alias `default`. Through the API the Secrets Store secret must be named `{gateway_id}_{provider_slug}_{alias}`, for example `codewalia_anthropic_default`.
- Requests carry only the gateway token. The gateway substitutes the stored key when no provider `Authorization` header is present.
- Turn on "Require provider credentials" and load no Unified Billing credits. Without that setting a request with no stored key falls through to Unified Billing, whose balance can go negative; with it the gateway answers 400.
- Optionally, a second alias named `eval` keeps harness spend on a separate key. The SDK helper exposes the alias as `byokAlias`; check that it works before relying on it.
- Gateway logs are on by default and hold prompts, which means code. Decide the logging setting when the gateway is created.

```ts
import { createAI } from "agents/models/ai-sdk";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";

// Gateway route, in a Worker: the AI binding. Outside one: { accountId, apiToken, id }.
const ai = createAI({ binding: env.AI, id: "codewalia" });
const anthropic = createAnthropic({ apiKey: "cloudflare" }); // placeholder
const openai = createOpenAI({ apiKey: "cloudflare" });

export const models = {
  finder: ai(anthropic("claude-sonnet-5-5")),
  verifier: ai(openai.responses("gpt-6.2-sol")),
};
```

On the direct route the same two provider factories are created with real keys from the environment and are not wrapped.

**Caching.** No response caching for finder and verifier calls on either route, since a cached review of changed code would be wrong; provider prompt caching does the saving there. Judge verdicts are cached by the harness itself, in its local store, keyed by the two texts, the judge model and the judge prompt, so a repeated pair costs nothing on either route and a changed prompt is never answered from the cache.

**Failure.** If a vendor fails after retries, the review ends as `neutral`. It does not fall back to the other vendor, because that would put finder and verifier on the same model family.

**Accounting.** Each step's token usage is written to `model_calls` and priced from a table in config. The budget check reads that ledger before every model call.

To confirm in Phase 0: how each provider reports cached tokens through the AI SDK, and how reasoning effort is set per vendor. To confirm in Phase 1b: that the placeholder-key pattern picks up stored keys as documented.

## GitHub integration

This section describes the App (Phase 1b). It is a GitHub App with four repository permissions and nothing else; it comments and reports a check, and it never approves, requests changes or pushes.

**Permissions.** Contents: read. Pull requests: write. Checks: write. Issues: read, because GitHub requires it to deliver `issue_comment` events, which is how `@codewalia` commands arrive. Metadata: read comes by default and covers reading a commenter's permission level.

**Events and triggers.**

| Event | Action | What codewalia does |
| --- | --- | --- |
| `pull_request` | opened, reopened, ready\_for\_review | Start a review, unless the PR is a draft or comes from a fork |
| `pull_request` | synchronize | Start a review only if the repo config sets `on_push: true` (off by default, to control cost) |
| `issue_comment` | created, body starts with `@codewalia` | Run the command if the author has write access: `review`, `review deep` |
| `pull_request` | closed and merged | Mark which findings were fixed before merge |
| `installation`, `installation_repositories` | any | Keep the list of installed repos current |

**Auth.** The Worker signs a short-lived JWT with the App's private key and exchanges it for installation tokens. Each review mints two, both narrowed with the `repositories` and `permissions` parameters:

- a clone token: Contents read on the one repo, used only by the sandbox's egress handler;
- an API token: Pull requests write and Checks write on the one repo, used only by the Workflow.

**Posting the review.** One call to create a review, with `commit_id` set to the head SHA and `event` set to `COMMENT`.

- Inline comments use `path`, `line` and `side: "RIGHT"`, plus `start_line` for a range.
- A finding outside the diff cannot be an inline comment, so it goes in the review body.
- If GitHub rejects the call with 422, retry once with every finding moved into the body, so a review is never lost to one bad line number.
- Each comment ends with a hidden marker, `<!-- codewalia:finding:{id}:{fingerprint}:{category} -->`. The `id` matches feedback to the finding. The `fingerprint` and category, with the comment's own file and line range, are how a later run sees that a finding is already on the PR and does not post it again.

Comment layout: a one-line title with severity and category, the claim, the evidence folded in a details block, then a suggestion block when the fix is mechanical.

**Check run.** Named `codewalia`, created `in_progress` at the start. In Phases 1 to 3 the conclusion is `success` when nothing was found and `neutral` otherwise, including when a review failed or was cut short. `failure` is reserved for merge gating, which no planned phase turns on yet. The summary field repeats the review summary; annotations are not used, because they would duplicate the inline comments.

**Webhook verification.** HMAC SHA-256 over the raw body against `X-Hub-Signature-256`, compared in constant time, before any parsing.

To confirm in Phase 1b: that Octokit's App and webhook packages run unmodified on Workers. The fallback is plain `fetch` plus Web Crypto.

## Action mode (Phase 1a)

Before the App exists, codewalia reviews the pull requests of the repo it is installed in through a GitHub Actions workflow that runs the CLI. Its first user is codewalia's own repository.

- **Trigger.** `pull_request` only: opened, reopened, ready for review. Never `pull_request_target`. A PR from a fork therefore gets no secrets and is not reviewed; that is the intended limit of this mode.
- **What runs.** The job checks out the PR head with full history, runs `walia review <base>..<head> --json`, then a poster turns the result into one PR review using the same renderer and sanitiser the App will use. The job's own `GITHUB_TOKEN` needs Contents read and Pull requests write. It posts a commit status or a check if the token allows it; otherwise the review is the only output.
- **Rules.** `.codewalia/` is read from the base ref, as everywhere.
- **Cost.** Standard runners are free for public repositories. Model calls use the direct route and the same per-review cap; the month cap is enforced by the spend limit on the keys, because a runner has no shared ledger.

This mode puts provider keys in the environment of a CI runner next to the agent loop, which the App's design avoids. It is accepted for a repo's own branches, under these guards:

- The keys are a separate pair with a low monthly limit at each provider, used by nothing else.
- The loop has read-only tools behind the path guard and no shell tool, so there is no tool that can read the environment.
- `datasets/` and test fixtures hold third-party text. They are in the repo's ignore globs, which removes them from the diff and from every tool.
- The workflow file pins its actions to commit SHAs and declares minimal `permissions`.

**Labels.** In this mode, and on a solo repo generally, "was the finding fixed before merge" measures little: the author fixes whatever the reviewer raises, right or wrong. The outcome metric is a label on each posted comment, set by the maintainer as a reaction: thumbs up for valid and worth acting on, confused for valid but not worth a comment, thumbs down for wrong. A collector reads reactions from accounts with write access and stores them as `feedback` rows of kind `label`.

## Sandbox

Each review gets its own Cloudflare Sandbox container that holds the code and nothing else: no credentials, no outbound access except a GitHub clone, and no execution of the repo's own code.

> **Read this first.** This section was written against the 0.x SDK and a preview. `@cloudflare/sandbox` 1.0 was released on 2026-09-30 and changed three things the text below relies on: outbound handling is now a `WorkerEntrypoint` with an `OUTBOUND_BY_HOST` mapping; the `timeout` option on `exec` was removed; and `gitCheckout` is replaced by `git clone` run through `exec`. The intent of every rule below stands. The API names do not, and this section is rewritten from the 1.0 docs before the Sandbox package is built.

**Image.** The Sandbox base image plus git, ripgrep and ast-grep for Phase 1. Linters, type checkers, SAST and secret scanners are added in Phase 2. The image must fit the instance's disk, so it stays lean.

**Instance type.**

| Phase | Type | vCPU | Memory | Disk | Why |
| --- | --- | --- | --- | --- | --- |
| 1 | `basic` | 1/4 | 1 GiB | 4 GB | Clone and search only |
| 2 | `standard-2` | 1 | 6 GiB | 12 GB | `tsc`, Pyright and Semgrep need the memory |

By my arithmetic a five-minute review on `basic` uses about 0.08 GiB-hours, so the plan's included 25 GiB-hours cover roughly 300 reviews a month. That allowance figure comes from third-party summaries of Cloudflare's rates.

**Clone.** A blobless partial clone (`--filter=blob:none`), then a checkout of the head SHA. History is complete for `git log`, and file contents are fetched only when read. Commands run as argument arrays through `exec`; the spec does not depend on the `gitCheckout` helper.

**Network.**

- `allowedHosts` is set to GitHub only, which makes it a deny-by-default allowlist.
- An `outboundByHost` handler for GitHub runs in the Workers runtime, outside the container, and adds the clone token to each request. The token never enters the sandbox.
- HTTPS interception needs the container to trust Cloudflare's runtime CA certificate, so the image includes `ca-certificates`.
- Outbound handlers only see ports 80 and 443. Confirm in Phase 1 that the allowlist also blocks other ports.

**Hardening inside the container.**

- No environment variables or mounted secrets.
- Git hooks disabled, no submodule recursion, LFS smudge skipped.
- Phase 1 never installs dependencies, builds or runs tests, because that would execute code from the PR.
- Tool paths are resolved and rejected if a symlink leads outside the repo.

**Lifetime and limits.**

- The sandbox ID is the review ID. It is destroyed in the `record` step; `sleepAfter` (default 10 minutes) catches any that are orphaned, and a daily sweep destroys leftovers.
- `exec` has no default timeout, so every call sets one: 30 seconds for a tool, 120 seconds for the clone.
- Each SDK operation counts as one subrequest. A review makes on the order of 150, well under the Workers Paid limit of 1,000 per request; RPC transport is available if that ever gets close.

**Execution sandbox (Phase 2).** Running repo code happens in a second sandbox, never the one the finder reads from. It has two stages:

1. Setup installs dependencies with `allowedHosts` limited to the package registries. No GitHub token and no secrets are present.
2. Run executes one test per claim with no network at all, a five-minute limit and a `standard-2` instance. The sandbox is destroyed afterwards.

At most three claims per review are executed: confirmed findings of high or critical severity first, then `unsure` verdicts. PRs from forks are never executed. A test that fails for the claimed reason marks the finding `reproduced`; anything else leaves a confirmed finding `reasoned`. An `unsure` finding is posted only when its test reproduces it.

## Repo configuration

A repo tunes codewalia with two optional files in `.codewalia/`, always read from the base branch so a PR cannot change the rules it is reviewed under.

`config.yml` holds switches and limits:

```yaml
version: 1
review:
  on_open: true
  on_push: false        # re-review on every push
  depth: standard       # standard | deep
  max_comments: 8       # inline comments per review
  min_severity: medium  # lower findings go to the summary only
ignore:
  - "**/*.lock"
  - "dist/**"
  - "**/*.generated.*"
categories:
  style: off            # off | summary | inline
  doc_defect: summary
verify:
  execute: false        # Phase 2: verifier may run one test per claim
budget:
  per_review_usd: 1.00  # can lower the global cap, never raise it
```

`rules.md` holds the repo's own review rules in plain Markdown, one rule per bullet, each with a reason. It is injected into the finder and verifier prompts as trusted instructions, so it is capped at 8 KB.

```markdown
- Every query on a tenant table must filter by tenant_id. Missing filters leak data across customers.
- Migrations must be backward compatible with the previous release. Deploys are rolling.
- Do not flag missing docstrings in tests/.
```

With neither file present, the defaults above apply and the only rule is the built-in one: report correctness and security problems, with evidence.

## Eval harness

Phase 0 delivers a CLI that reviews a local diff and a harness that scores the reviewer against known answers; nothing else is built until it reports a baseline.

**Dataset.** One JSON line per case, in the repo's `datasets/` folder:

```ts
interface EvalCase {
  id: string;
  repo: string;            // owner/name
  prUrl: string;
  baseSha: string;
  headSha: string;
  language: string;
  golden: {
    id: string;
    text: string;          // the issue a good reviewer should raise
    severity: Severity;
    categories: Category[];
    file?: string;
  }[];                     // empty for a clean PR
}
```

- **Main set:** Martian's offline benchmark, MIT licensed: 50 PRs from Sentry (Python), Grafana (Go), Cal.com (TypeScript), Discourse (Ruby) and Keycloak (Java), with 173 golden comments by its README. They live in `offline/golden_comments/`, one JSON file per repo; the importer maps their fields once the exact keys are read from those files.
- **Second set:** the 25-PR test set of [ReviewBench](https://github.com/review-bench/ReviewBench), MIT licensed, with 342 golden findings by its README. It is built differently and by other people, which is the point: a mechanism is kept only if it helps on both. Its scores are reported beside Martian's and never pooled with them.
- **Smoke set:** 10 of the Martian 50, two per repo, fixed. It answers one question, "did this change break the pipeline?", and nothing else. No mechanism is kept or dropped on a smoke result.
- **Own cases:** added over time with `walia eval add`, including clean PRs with nothing to find.

What these sets cannot tell us is stated once, here, and repeated in every report:

- **Size.** The smoke set has about 35 golden comments, so recall measured on it is uncertain by roughly ±17 points; on the 173 of the main set, roughly ±7.5 (95%, simple binomial, before allowing for comments clustering in PRs and for judge error). Differences smaller than that are not findings.
- **Incomplete answers.** A correct finding that is not in the golden set counts as a false positive. That understates precision, and it punishes exactly what a good verifier keeps.
- **Leakage.** Both sets are public, so the models may have seen these PRs. The Martian README says so itself.
- **Languages.** Only 20 of the 50 Martian PRs are Python or TypeScript, the plan's first languages.
- **Other people's numbers.** The Martian leaderboard uses three judge models of its own. Our scores compare our runs with each other, and with the leaderboard only roughly.

**Scoring.** The method follows Martian's so results are comparable.

1. Run the reviewer on each case with the local workspace.
2. For each finding and each golden comment on the same PR, ask the judge model whether they describe the same underlying issue. Different wording is fine.
3. Match one to one. Precision is matched findings over posted findings. Recall is matched golden comments over all golden comments counted.
4. Report two profiles: all categories, and core (excluding `style` and Martian's `speculative` tag).

Each run also reports F1, recall by severity, comments per PR, cost per PR, and median and 95th-percentile latency.

**Adjudicated precision.** For the baseline of record, every finding that matched no golden comment is read against the code and labelled valid or not valid. The report then gives precision twice: strict (as scored) and adjudicated (valid unmatched findings counted as correct). Recall is unchanged. The labels are stored and reused, so a finding adjudicated once is not read again.

**Comparing two runs.** Two things can make a difference look real when it is not, and each has its own check:

- *Which PRs happen to be in the set.* `walia eval compare` resamples the PRs with replacement, a few thousand times, recomputes the difference each time and reports the 95% interval. Both runs are scored on the same PRs, so the comparison is paired.
- *Run-to-run variation of the finder.* The same config is run more than once from scratch and the spread recorded.
- *Run-to-run variation of the verifier.* When two runs replay the same stored candidates, the finder's variation cancels and only the verifier's is left. It is measured by settling the same candidates a second time with the same config.

A change counts only if its interval excludes zero and it is larger than the spread that applies to that pair of runs. The harness gate reports the smallest difference this method can detect on each set, and the "kept if" rules are read against that number.

**Stage cache.** A review has an expensive, variable half (the finder) and a cheaper half that judges a fixed list (evidence check, verifier, rank). The runner stores each case's candidate list once per finder config and repeat, including a list the budget cut short, which is replayed as it is and still marked cut short. A replay's second half starts with the budget the first half left, not with a fresh one. A run that changes only the second half replays it on the stored candidates. Finder alone, finder with the evidence check, cross-vendor verifier and same-vendor verifier are then one finder pass and four replays: cheaper, and they differ by the stage under test and nothing else. Repeats made to measure variation never share a cache entry.

**The harness comes first.** The first paid runs use only a single-pass reviewer with no tools: one model call per PR. They produce the first baseline, the run-to-run spread, the smallest detectable difference, and a hand check of the judge. The finder is built after that gate, not beside it.

**Baselines,** in this order: the single-pass prompt (at the harness gate), the finder alone, the finder with the evidence check, the finder with the cross-vendor verifier, the finder with a same-vendor verifier, then [PR-Agent](https://github.com/The-PR-Agent/pr-agent) on the same cases.

**Ablations.** Each mechanism in [Where codewalia goes further](#where-codewalia-goes-further) has a config flag, so a run can switch one off and `walia eval compare` shows what it contributes.

**ReviewBench in full (Phase 2).** The full set is 219 PRs from 187 repositories in 19 languages. An official leaderboard entry needs a container image, your own model key and three rounds on all 219, judged by ReviewBench's own judge; results from a local run may not be published as leaderboard results. It reports two metric families: grounded scores, and augmented scores in which a valid finding missing from the golden set is not counted as noise. That is a Phase 2 item; Phase 0 uses only the 25-PR test set, scored by our own scorer.

**CLI.** The binary installs as `codewalia` with `walia` as an alias.

| Command | What it does |
| --- | --- |
| `walia review <base>..<head>` | Review a diff in the current repo and print findings; `--json` for machines |
| `walia eval import-martian <path>` | Convert the Martian files into `EvalCase` lines |
| `walia eval import-reviewbench <path>` | Convert the ReviewBench test set into `EvalCase` lines |
| `walia eval run --set smoke` | Run a set under a named config and store the result |
| `walia eval compare <run> <run>` | Show the change in precision, recall, cost and latency, with its interval |
| `walia eval rejudge <run>` | Score a stored run again after the judge prompt changed; judge calls only |
| `walia eval adjudicate <run>` | Walk through the run's unmatched findings and label each valid or not valid |
| `walia eval add --pr <url>` | Add one of your own PRs as a case and enter its golden comments |

Results go to a local SQLite file with the same shape as the `eval_runs` table, plus a Markdown report per run.

## Budgets and limits

Spend is capped per review, per eval run and per month, sized so a typical review never hits a cap and a runaway one stops within cents of it.

| Scope | Cap | At the cap |
| --- | --- | --- |
| Standard review | $1.00 | Finder stops, existing candidates are verified, review posts with a cut-short note |
| Deep review | $3.00 | Same |
| Smoke eval run (10 PRs) | $5 | Run stops and reports partial results as partial |
| Full eval run (Martian, 50 PRs) | $25 | Same |
| ReviewBench test run (25 PRs) | $12.50, proposed | Same |
| Month, everything | $100, alert at $80 | Automatic reviews are skipped with a check-run note; eval runs refuse to start |

The ReviewBench row is new and is the same $0.50 a PR as the two rows above it. It is a proposal until the maintainer confirms it.

**Why these numbers.** The plan estimated a standard review at about $0.40, so the cap is 2.5 times the expected cost: room for a large PR, not for a loop that has lost its way. All of these rest on estimated token counts and should be reset from the ledger after the first full run.

**What the month buys.** Deciding on the full sets costs more than deciding on the smoke set did. At the $0.40 estimate, one fresh pass over Martian is about $20 and over the ReviewBench test set about $10; a replay costs only the verifier's share. The Phase 0 baseline needs about four fresh Martian passes, one ReviewBench pass and a few replays, which is close to the whole $100. The runs are therefore listed in priority order, the month cap decides how far they get, and the rest waits for the next month. The cap is not raised to fit the plan.

**Quality comes first inside the cap.** The finder and verifier start on mid-tier models from both vendors and change only when the harness shows another model scores better for the money. Savings come from prompt caching, the stage cache, skipping by path rule, and not reviewing on every push. If more than one review in ten hits its cap, raise the cap instead of trimming the step limit.

**Enforcement, in three layers.**

1. The ledger: before every model call, the loop sums `model_calls` for the review, the run and the month, and refuses the call if the next one could cross a cap.
2. The providers: a monthly spend limit on each API key in the Anthropic and OpenAI consoles, set a little above the share expected for that vendor.
3. The gateway, in the App only: rate limiting on the `codewalia` gateway as a backstop against a bug that bypasses the ledger. On the direct route the provider limit in layer 2 is the only backstop, so it is set before the first paid call.

Other limits, all tunable: 15 candidates per finder run, 8 inline comments per review, 30 finder steps (60 in deep mode), 10 verifier steps, 400 changed lines before a diff is split.

## Security

The design assumes every PR is written by an attacker who knows how codewalia works, and makes sure the model has nothing worth stealing and no way to act.

| Threat | Defence |
| --- | --- |
| Prompt injection in a PR title, description, comment or file | PR content enters prompts as quoted data inside marked blocks. The loops have read-only tools and no network or posting ability. All side effects happen in ordinary code after the loops end. |
| An injected finder persuading the verifier | The verifier runs on another vendor, sees only the claim and evidence, and re-reads the code itself. |
| Hostile text reaching GitHub through a finding | Findings are structured fields. Before posting, strip mentions, external links and raw HTML other than the details block. |
| Secret theft from the sandbox | There are none to steal. The clone token is added at the egress handler, and provider keys live on the gateway. |
| Data leaving the sandbox | Deny-by-default egress with GitHub as the only allowed host. |
| Code from the PR executing | Phase 1 never installs, builds or tests. Git hooks, submodules and LFS smudge are off. |
| A PR rewriting its own review rules | `.codewalia/` is read from the base branch only. |
| Forged or replayed webhooks | Signature check on the raw body; the Workflow instance ID makes a replay a no-op. |
| Running up the bill | Commands need write access, fork PRs are not reviewed automatically, and the three budget layers apply. |
| Keys on a CI runner, in Action mode | No fork PR ever gets them (`pull_request` trigger only). The loop has no shell tool and no tool that reads the environment. Third-party text in the repo is ignored by the diff and refused by the tools. The keys are a separate pair with a low monthly limit. |
| An over-powerful token leaking | Installation tokens are narrowed to one repo and the minimum permission, and the App holds no write access to code. |

The 2026 attacks on CI-based reviewers worked because the agent had a shell with secrets in its environment and could post on its own. In the App neither is true: the model cannot post anything itself, and there is nothing in its reach to leak. In Action mode the keys are in the process environment, so the second half of that sentence rests on the tools: none of them can read the environment or run a command the model wrote.

**Data handling.** Source code is sent to Anthropic and OpenAI under your own keys, and AI Gateway logs can hold prompts, which means code. For your own repos that is your call. Code that belongs to anyone else, an employer included, is not reviewed, cloned or used as test data until its owner has agreed to that and to the retention settings on the gateway and at each provider.

## Repo layout and build order

One TypeScript monorepo, split so that everything Phase 0 needs runs on a laptop with no Cloudflare deploy.

```text
codewalia/
  packages/
    core/             Finding schema, diff parser, Reviewer, tools, prompts, budget
    models/           gateway client, model registry, price table, usage ledger
    workspace-local/  Workspace over a local checkout (Phase 0)
    workspace-cf/     Workspace over Cloudflare Sandbox (Phase 1)
    eval/             dataset, runner, judge, scorer, reports
    github/           comment rendering and posting; later App auth and webhook verification
    cli/              the codewalia and walia binaries
    action/           the workflow and poster for Action mode (Phase 1a)
  apps/
    worker/           webhook Worker, Workflow, Sandbox class, wrangler config
  sandbox/            Dockerfile for the review image
  datasets/           imported Martian and ReviewBench cases and your own
```

`core` depends on nothing platform-specific, which is what lets the harness and production run the same reviewer.

Phase 0, in order. Each item ends with something you can run:

- [ ] `core`: the `Finding` schema with validation, the diff parser, and the budget ledger with tests
- [ ] `models`: call Claude and GPT directly with keys from the environment, and record usage
- [ ] `eval`: the Martian and ReviewBench importers, the runner with its stage cache, the judge and the scorer
- [ ] `core`: the `review()` pipeline and rank, with a single-pass reviewer plugged in
- [ ] `cli`: the binary, `walia doctor` and the `walia eval` commands
- [ ] **Harness gate:** the single-pass baseline, the run-to-run spread, the smallest detectable difference, and the judge hand check. The maintainer decides whether the harness is trusted.
- [ ] `workspace-local` and the eight tools, tested against a small fixture repo
- [ ] The finder loop, exposed as `walia review <base>..<head>`
- [ ] The evidence check and the verifier
- [ ] Baselines in priority order: finder with the full pipeline, its replays (no gates, evidence check only, same-vendor verifier), a repeat, the other pairing, ReviewBench, PR-Agent
- [ ] Adjudicated precision for the baseline of record, and a first reset of the budget numbers from the ledger

That last item is the Phase 0 gate from the plan: baseline precision and recall recorded.

Phase 1a, Action mode, in order:

- [ ] `github`: the comment renderer, the sanitiser and the review poster, tested against recorded API responses
- [ ] `action`: the workflow and the poster script; the first review of one of codewalia's own PRs
- [ ] The label collector, which starts the labelled-precision metric

Phase 1b, the App, in order:

- [ ] `models`: the gateway route
- [ ] Register the GitHub App on your own account and install it on one test repo
- [ ] `github`: App auth, webhook verification, the event filter and the check run
- [ ] Webhook Worker: verify, filter, enqueue; D1 schema
- [ ] Workflow skeleton with the ten steps stubbed, and the check run opening and closing
- [ ] Sandbox class, image and egress handler; clone a private test repo with no token inside the container
- [ ] `workspace-cf`, then the real `find` and `verify` steps
- [ ] `post` and `record`; first end-to-end review on a real PR
- [ ] Merge handler that records labels, reactions and which findings were fixed before merge

## Open questions

None of these blocks Phase 0; the first group is checked by building, the second needs a decision from you.

To confirm by building:

- [ ] How each provider reports cached input tokens through the AI SDK, so the ledger prices them correctly (Phase 0)
- [ ] Whether the Actions `GITHUB_TOKEN` can create a check run; GitHub's REST page and its workflow-syntax page read differently (Phase 1a)
- [ ] The placeholder-key pattern uses keys stored on the gateway when called through the AI SDK from a Worker (Phase 1b)
- [ ] The `eval` key alias works through the SDK path (Phase 1b)
- [ ] How the egress handler knows which sandbox a request came from, so it can pick the right clone token (Phase 1b)
- [ ] What the 1.0 Sandbox SDK does with traffic on ports other than 80 and 443 when internet access is on (Phase 1b)
- [ ] Octokit's App and webhook packages run on Workers as they are (Phase 1b)
- [x] Whether the `issue_comment` subscription needs Issues read: it does, per GitHub's webhook docs on 2026-12-03

Decisions, settled on 3 December unless marked open:

- [x] **Licence**

  Apache-2.0, for its patent grant. The text is in `LICENSE`.
- [ ] **Other people's code** (standing): nothing that is not the maintainer's own or public is reviewed, cloned, executed or stored until its owner agrees, retention settings included.
- [x] **Running repo code**

  Yes from Phase 2, inside the verifier only. Setup may reach package registries and nothing else. The test run has no network and no credentials. Limits: one test per claim, three claims per review, five minutes each, on a `standard-2` instance. Never for PRs from forks. Repos opt in with `verify.execute: true` in the base-branch config.
- [x] **Deep mode**

  More steps plus a second finder on the other vendor, not a stronger model. My estimate is about $1.30 a review, inside the $3 cap. Claude Opus 5.5 stays a harness experiment and replaces the second finder only if it finds more per dollar.
- [x] **Transcripts**

  Keep full transcripts in a private R2 bucket: 30 days for reviews of your own repos, 90 days for eval runs, deleted by a lifecycle rule. They contain source code, so access matches the code.
- [ ] **Name checks** (open): the GitHub account `codewalia` belongs to someone else, and GitHub does not let an App take the name of an account you do not own. Register the App as `codewalia-review`, shown as `codewalia-review[bot]`, and confirm the name is free at registration. `codewalia` stays for the CLI, the npm package and the check run. On 2026-12-03 the npm name and the `.com`, `.dev` and `.ai` domains were unregistered, and a web search found no product of that name. Trademark is unchecked.

## Changes since revision 28

Made on 2026-12-03 after a design review. Each is a change of design, not of wording.

| # | Change | Where |
| --- | --- | --- |
| 1 | The smoke set is a breakage check only. Decisions come from the full Martian set and the ReviewBench test set, with a paired resampling interval and a measured run-to-run spread. | Eval harness |
| 2 | A stage cache replays the evidence check, verifier and rank on stored finder candidates. | Eval harness |
| 3 | A same-vendor verifier control is added, so the cross-vendor claim is tested. | Where codewalia goes further, Model routing |
| 4 | Adjudicated precision is reported beside strict precision for the baseline of record. | Eval harness |
| 5 | A harness gate on a single-pass reviewer comes before the finder is built. | Eval harness, build order |
| 6 | The CLI and the harness call the providers directly with keys from the environment. The gateway serves the App only. | Model routing |
| 7 | "Require provider credentials" is switched on at the gateway. The earlier text said a keyless request would fail by itself; it would not. | Model routing |
| 8 | No triage model in Phases 0 and 1. Skipping is a path rule; there is no prose walkthrough. | Review lifecycle, Model routing |
| 9 | `Finding.id` is random and a separate `fingerprint` carries identity. `inDiff` is computed. | Data model |
| 10 | The file tools refuse paths matching the ignore globs. | Agent loop and tools |
| 11 | Phase 1 splits: Action mode on a repo's own branches first, the App after. | Action mode, build order |
| 12 | The Phase 1 outcome metric is a label on each posted comment, not address rate. | Action mode, Data model |
| 13 | The Sandbox section is flagged as written against a pre-1.0 SDK. | Sandbox |
| 14 | The App needs Issues read. | GitHub integration |
| 15 | A budget row for a ReviewBench test run is proposed. | Budgets and limits |

## Sources

Pages opened on 3 December 2026 for the platform details in this spec. Limits and prices change, so re-check them before relying on a number.

- Cloudflare Sandbox: [API quick reference](https://developers.cloudflare.com/.well-known/skills/sandbox-sdk/references/api-quick-ref.md), [general availability post](https://blog.cloudflare.com/sandbox-ga), [limits](https://developers.cloudflare.com/sandbox/sdk/platform/limits/), [outbound traffic](https://developers.cloudflare.com/sandbox/sdk/guides/outbound-traffic/), [git workflows](https://developers.cloudflare.com/sandbox/guides/git-workflows/index.md)
- [Cloudflare Containers limits](https://developers.cloudflare.com/containers/platform-details/limits/) for instance types
- [Cloudflare Workflows limits](https://developers.cloudflare.com/workflows/reference/limits)
- AI Gateway: [stored keys (BYOK)](https://developers.cloudflare.com/ai-gateway/configuration/bring-your-own-keys/index.md), [AI SDK provider](https://developers.cloudflare.com/agents/models/ai-sdk/)
- [Workers AI pricing](https://developers.cloudflare.com/workers-ai/platform/pricing/) for the embedding models
- AI SDK: [ToolLoopAgent reference](https://ai-sdk.dev/v7/docs/reference/ai-sdk-core/tool-loop-agent)
- GitHub REST API: [pull request reviews](https://docs.github.com/en/rest/pulls/reviews), [check runs](https://docs.github.com/en/rest/checks/runs), [installation access tokens](https://docs.github.com/en/enterprise-server@3.15/apps/creating-github-apps/authenticating-with-a-github-app/generating-an-installation-access-token-for-a-github-app)
- [Martian Code Review Bench repository](https://github.com/withmartian/code-review-benchmark)
- [ReviewBench repository](https://github.com/review-bench/ReviewBench)
- Sandbox SDK 1.0: [changelog](https://developers.cloudflare.com/changelog/product/sandbox/), [migration guide](https://developers.cloudflare.com/sandbox/sdk/migrate/)
- [AI Gateway Unified Billing](https://developers.cloudflare.com/ai-gateway/features/unified-billing/), for the "Require provider credentials" setting
- GitHub: [events that trigger workflows](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows), for what a fork PR receives; [webhook events and payloads](https://docs.github.com/en/webhooks/webhook-events-and-payloads), for the Issues permission

* [Introducing TREX](https://www.greptile.com/blog/trex) and [how TREX was built](https://greptile.com/blog/trex-code-execution), Greptile
* [Rule Miner](https://docs.qodo.ai/governance/rule-enforcement/rule-miner) and [PR history-aware code review](https://www.qodo.ai/glossary/what-is-pr-history-aware-code-review/), Qodo
* [ReviewBench: an open benchmark for AI code review](https://github.blog/ai-and-ml/github-copilot/reviewbench-an-open-benchmark-for-ai-code-review/), GitHub
* [github.com/codewalia](https://github.com/codewalia), the existing account that holds the handle

Read from search excerpts only, not the full page: the outbound-traffic and git-workflows guides, the Sandbox limits page, and the installation-token guide. Not taken from a source: event names, the review-comment `line` and `side` fields, and the webhook signature header are from my own knowledge of the GitHub API and are worth a glance at the docs when you build that part.
