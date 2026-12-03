# Contracts

These types, limits and boundaries are shared by every package. The code is `packages/core/src/contracts.ts` and `packages/core/src/limits.ts`, which mirror this file. A test in `packages/core/test` fails if the two drift apart.

Where this file adds something the spec does not define (marked **added**), it is a decision made so that the packages can be developed independently. The spec stays the authority on behaviour.

## Package boundaries

| Package | npm name | May import | Must not import |
| --- | --- | --- | --- |
| `packages/core` | `@codewalia/core` | `ai`, `zod`, `yaml`, one small glob matcher, Node built-ins used only behind the `Workspace` interface | Any Cloudflare, GitHub or SQLite package |
| `packages/models` | `@codewalia/models` | `core`, `ai`, `@ai-sdk/anthropic`, `@ai-sdk/openai`; `agents` for the gateway route only (Phase 1b) | `eval`, `github`, `cli` |
| `packages/workspace-local` | `@codewalia/workspace-local` | `core`, Node built-ins | Anything Cloudflare |
| `packages/workspace-cf` | `@codewalia/workspace-cf` | `core`, `@cloudflare/sandbox` | Node-only modules |
| `packages/eval` | `@codewalia/eval` | `core`, `models`, `workspace-local`, a SQLite driver | `github`, anything Cloudflare runtime |
| `packages/github` | `@codewalia/github` | `core`, Octokit or `fetch` and Web Crypto | Node-only modules (it runs on Workers and on Node) |
| `packages/cli` | `codewalia` | every package above except `workspace-cf` | |
| `packages/action` | private, **added** (Phase 1a) | `core`, `github`, Node built-ins; it runs the `codewalia` binary as a process | `eval`, anything Cloudflare |
| `packages/test-fixtures` | private, **added** | Node built-ins | Used by tests only; never by shipped code |
| `apps/worker` | private | `core`, `models`, `workspace-cf`, `github` | `eval`, `cli`, `workspace-local` |

`core` holds the reviewer and must run unchanged on a laptop and in a Worker. That is what makes harness numbers describe production.

## Core types

From the spec:

```ts
export type Severity = "low" | "medium" | "high" | "critical";
export type Category =
  | "bug" | "security" | "concurrency" | "data" | "api"
  | "perf" | "test_gap" | "doc_defect" | "style";
export type Verdict = "confirmed" | "refuted" | "unsure";

export interface Evidence {
  file: string;        // repo-relative, forward slashes
  startLine: number;   // 1-based, inclusive, head version
  endLine: number;
  excerpt: string;     // the lines quoted, or command output
}

export interface Finding {
  id: string;          // random, set by code; see "Finding id and fingerprint"
  fingerprint: string; // set by code; see "Finding id and fingerprint"
  file: string;
  startLine: number;
  endLine: number;
  inDiff: boolean;     // set by code from the diff; false: goes in the summary, not inline
  severity: Severity;
  category: Category;
  title: string;       // one line
  claim: string;       // what is wrong and why it matters
  evidence: Evidence[]; // at least one, or the finding is rejected
  suggestion?: string;
  confidence: number;  // 0 to 1
  source: "finder" | "static";
  verdict?: Verdict;
  verifierNote?: string;
}

export interface Workspace {
  exec(argv: string[], opts?: { cwd?: string; timeoutMs?: number }):
    Promise<{ stdout: string; stderr: string; exitCode: number }>;
  readFile(path: string): Promise<string>;
}

export interface ReviewInput {
  repo: string; baseSha: string; headSha: string;
  diff: DiffFile[];
  rules: string;
  intent: { title: string; body: string; issue?: string }; // untrusted
  depth: "standard" | "deep";
}

// Why a find run ended. "budget" is what sets cutShort.
export interface FindResult {
  candidates: Finding[];
  stoppedBy: "done" | "steps" | "budget";
}

export interface Reviewer {
  find(input: ReviewInput, ws: Workspace, budget: Budget): Promise<FindResult>;
  verify(candidate: Finding, input: ReviewInput, ws: Workspace, budget: Budget):
    Promise<{ verdict: Verdict; note: string }>;
}
```

**Added**, because the spec names these without defining them:

```ts
export interface DiffHunk {
  oldStart: number; oldLines: number;
  newStart: number; newLines: number;
  header: string;      // text after the second @@
  lines: string[];     // each keeps its leading "+", "-" or " "
}

export interface DiffFile {
  path: string;        // new path, repo-relative, forward slashes
  oldPath?: string;    // set for renames
  status: "added" | "modified" | "deleted" | "renamed";
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[];   // empty for binary files
}

export type ModelRole = "finder" | "verifier" | "judge";   // a later phase may add roles

// Which vendor finds and which verifies. The two "-only" pairings put both on one
// vendor; they are a control for the eval harness and are refused everywhere else.
export type Pairing = "claude-finds" | "gpt-finds" | "claude-only" | "gpt-only";

export interface ModelCall {
  role: ModelRole;
  model: string;       // the model ID sent to the gateway
  inputTokens: number; // uncached input tokens
  cachedTokens: number;
  outputTokens: number;
  costUsd: number;
  ms: number;
}

// What the reviewer sees. One Budget covers one review.
export interface Budget {
  readonly capUsd: number;
  spentUsd(): number;
  canSpend(estimateUsd: number): boolean; // false if it could cross any cap
  record(call: ModelCall): Promise<void>;
}

// Storage port behind Budget. Local SQLite in Phase 0, D1 in Phase 1.
export interface LedgerStore {
  append(row: ModelCall & { reviewId?: string; runId?: string; at: string }): Promise<void>;
  sumUsd(filter: { reviewId?: string; runId?: string; month?: string }): Promise<number>; // month: "YYYY-MM"
}

import type { LanguageModel } from "ai";
export interface ModelSet {
  finder: LanguageModel;
  verifier: LanguageModel;
  judge?: LanguageModel;                 // eval only
  pairing: Pairing;
  ids: { finder: string; verifier: string; judge?: string }; // for the ledger and reports
}

export interface Pricer {
  costUsd(model: string, usage: { inputTokens: number; cachedTokens: number; outputTokens: number }): number;
}

// Turns what the AI SDK reports for one call into the three counts the ledger prices.
// Implemented in packages/models, because the details differ per vendor.
export interface UsageReader {
  read(role: ModelRole, usage: unknown, providerMetadata: unknown):
    { inputTokens: number; cachedTokens: number; outputTokens: number };
}

// Switches for the mechanisms the harness measures. Later phases add fields.
// Both apply in settle() only, so changing one never invalidates the stage cache.
export interface Flags {
  verifier: boolean;       // false: finder-only baseline
  evidenceCheck: boolean;  // false: skip the mechanical check
}

export interface RepoConfig {
  version: 1;
  review: { onOpen: boolean; onPush: boolean; depth: "standard" | "deep";
            maxComments: number; minSeverity: Severity };
  ignore: string[];
  categories: Partial<Record<Category, "off" | "summary" | "inline">>;
  verify: { execute: boolean };
  budget: { perReviewUsd: number };
}

export interface ReviewResult {
  candidates: Finding[];  // everything found, with verdicts where verified
  posted: Finding[];      // would be inline comments, after rank
  summaryOnly: Finding[]; // confirmed but outside the diff, under min severity, or category "summary"
  cutShort: boolean;      // the budget stopped the finder
  costUsd: number;
  ms: number;
}
```

`core` exports one entry point that the CLI, the eval runner and the Workflow all use, in two halves:

```ts
export type CreateReviewerFn = (deps: {
  models: ModelSet; pricer: Pricer; usage: UsageReader; config: RepoConfig;
}) => Reviewer;

// A reviewer plus everything about its first half that the stage cache must hash.
export interface ReviewerBundle {
  reviewer: Reviewer;
  findConfig: Record<string, string | number>; // model ID, prompt text, tool names, limits
}

export interface ReviewDeps {
  reviewer: Reviewer; budget: Budget; config: RepoConfig; flags: Flags;
}

// First half: split the diff if large, run find on each group, merge the candidates.
export interface FindOutcome {
  candidates: Finding[];  // no verdicts yet
  cutShort: boolean;
  costUsd: number;
  ms: number;
}
export type FindCandidatesFn = (input: ReviewInput, ws: Workspace, deps: ReviewDeps) =>
  Promise<FindOutcome>;

// Second half: evidence check → verify each candidate → rank. It never changes its input.
export type SettleFn = (found: FindOutcome, input: ReviewInput, ws: Workspace, deps: ReviewDeps) =>
  Promise<ReviewResult>;

// review = settle(await findCandidates(...), ...)
export type ReviewFn = (input: ReviewInput, ws: Workspace, deps: ReviewDeps) =>
  Promise<ReviewResult>;
```

These four are function types, not declared functions. The packages that implement them export `createReviewer`, `findCandidates`, `settle` and `review` and check each against its type, so the root `index.ts` never exports one name twice.

The split is there for two callers: the Workflow runs the halves as separate durable steps, and the eval runner stores a `FindOutcome` once and replays `settle` on it under different flags and pairings (the stage cache). `ReviewResult.costUsd` and `ms` are the sum of both halves, whether the first came from the cache or not. The smaller stages inside each half are exported too.

### Finding id and fingerprint

Both are set by `report_finding`, never by the model.

- `id` is a random UUID. It names one candidate in one run.
- `fingerprint = sha256(file + "\n" + category + "\n" + normaliseCode(anchor))`, first 16 hex characters. `anchor` is the excerpt of the first evidence item whose `file` equals the finding's `file`, or of the first evidence item if none does. `normaliseCode` converts line endings to LF, trims each line, drops empty lines and joins with `\n`.

Two findings are **the same finding** when their fingerprints are equal, or when they have the same `file` and `category` and their line ranges overlap. `core` exports this as `sameFinding(a, b)`; rank and the poster both use it and nothing else decides identity.

### Eval types

`EvalCase` is as in the spec's "Eval harness" section, with three fields **added**: `dataset: "martian" | "reviewbench" | "own"` on the case (its `id` starts with the same word and a slash), `intent?: { title: string; body: string }` on the case, when the source data has the PR's title and description, and `speculative?: boolean` on each golden comment, for Martian's `speculative` tag (it is not one of our categories). Also **added:**

```ts
export interface CaseResult {
  caseId: string;
  result?: ReviewResult;
  findFromCache: boolean; // the first half was replayed from the stage cache
  error?: string;        // the case failed to run; it is reported, not scored as zero findings
}

export interface Score {
  profile: "all" | "core";   // core excludes style and Martian's "speculative" tag
  posted: number; golden: number; matched: number;
  precision: number; recall: number; f1: number;
  adjudicated?: {            // present once unmatched findings have been labelled
    labelled: number; valid: number; unlabelled: number;
    precision: number;       // (matched + valid) / posted
  };
  recallBySeverity: Record<Severity, number>;
  commentsPerPr: number;
  costPerPrUsd: number;
  latencyMsP50: number; latencyMsP95: number;
}

export interface EvalRun {
  id: string; dataset: string; configName: string; configHash: string;
  findHash: string;      // the part of the config that decides the first half
  repeat: number;        // 0 for a single run; repeats never share a stage-cache entry
  settleRepeat: number;  // 0 normally; above 0 when the same candidates are settled again
  startedAt: string; partial: boolean; costUsd: number;
  scores: Score[]; cases: CaseResult[];
}

// What compareRuns returns for each metric.
export interface MetricDelta {
  metric: "precision" | "recall" | "f1";
  profile: "all" | "core";
  delta: number;                 // b minus a, on the cases both runs finished
  interval95: [number, number];  // paired bootstrap over cases
  runSpread?: number;            // the spread that applies to this pair, when measured
  real: boolean;                 // interval excludes zero and |delta| exceeds runSpread
}
```

For scoring, "posted findings" means `posted` plus `summaryOnly` from `ReviewResult`: everything a reader of the review would see.

The stage cache key is `(caseId, findHash, repeat)`. `findHash` covers the finder model ID, the finder prompt, the tool set, the limits that bind the finder, the depth and the repo rules. It does not cover the verifier, the flags or the pairing's verifier side.

Which spread applies to a pair of runs depends on what they share:

- **Same `findHash` and `repeat`** (two replays of the same candidates, or a run and its replay): the finder's variation cancels. The spread is the second half's own, measured by settling the same candidates again with the same config (`settleRepeat` above 0). When neither run calls a model in its second half, the spread is zero.
- **Anything else** (fresh against fresh): the spread is the fresh one, measured by a `repeat` of the same config.

A replayed `settle` does not start with a full review budget. Its budget is created with the stored `FindOutcome.costUsd` already counted against the review cap, so the second half has exactly what a fresh run would have had left.

## Limits

All from the spec. They live in `packages/core/src/limits.ts` as named constants; nothing hard-codes a number. The caps in "Budgets" below are named constants in the same file.

| Constant | Value |
| --- | --- |
| Finder steps, standard / deep | 30 / 60 |
| Verifier steps | 10 |
| Candidates per finder run | 15 |
| Inline comments per review | 8 |
| Changed lines before a diff is split | 400 |
| `read_file` lines per call | 400 |
| `search` matches | 100 |
| `find_symbol` matches | 50 |
| `list_dir` entries | 200 |
| `git_log` commits | 20 |
| `git_show` lines | 400 |
| Tool `exec` timeout | 30 s |
| Clone `exec` timeout | 120 s |
| `rules.md` size | 8 KiB |

## Budgets

| Scope | Cap |
| --- | --- |
| Standard review | $1.00 |
| Deep review | $3.00 |
| Smoke eval run (10 PRs) | $5 |
| Full eval run (Martian, 50 PRs) | $25 |
| ReviewBench test run (25 PRs) | $12.50, proposed; not in force until the maintainer confirms it |
| Month, everything | $100, alert at $80 |

A replay from the stage cache is a run like any other and has the cap of its set. A repo's `budget.per_review_usd` can lower the review cap and never raise it. These numbers change here and in `limits.ts` together, never in passing.

## Model roles

With the default pairing, `claude-finds`:

| Role | Model ID | Vendor |
| --- | --- | --- |
| finder | `claude-sonnet-5-5` | Anthropic |
| verifier | `gpt-6.2-sol` | OpenAI |
| judge (pinned) | `gpt-6.1-terra` | OpenAI |

`gpt-finds` swaps the first two. `claude-only` uses `claude-sonnet-5-5` for both and `gpt-only` uses `gpt-6.2-sol` for both. There is no triage model.

List prices per million tokens, input / cached input / output, read from the vendors' pricing pages on 2026-12-03: Claude Sonnet 5.5 $2 / $0.10 / $10, cache write $2.50 (5 minutes); GPT-6.2 Sol $2 / $0.10 / $10; GPT-6.1 Terra $1 / $0.05 / $5. The price table is config in `packages/models`. Each page is read again when the table is built.

These IDs were checked against the vendors' documentation on 2026-12-03. If a call fails on one, read the vendor's current documentation; never substitute an ID from memory.

## Repo config mapping

`.codewalia/config.yml` uses snake_case keys (`on_open`, `max_comments`, `min_severity`, `per_review_usd`); `RepoConfig` uses camelCase. The parser maps between them and fills the defaults shown in the spec's "Repo configuration" section. Unknown keys are an error with the key named. Categories not listed default to `inline`, except `style` (`off`) and `doc_defect` (`summary`).

## Environment variables

| Name | Used by | Meaning |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | CLI, eval, Action | Direct route: the Anthropic key |
| `OPENAI_API_KEY` | CLI, eval, Action | Direct route: the OpenAI key |
| `CODEWALIA_ROUTE` | CLI, eval | `direct` (default) or `gateway` |
| `CLOUDFLARE_ACCOUNT_ID` | gateway route only (Phase 1b) | Account that owns the gateway |
| `CLOUDFLARE_API_TOKEN` | gateway route only (Phase 1b) | Token for gateway calls |
| `CODEWALIA_GATEWAY_ID` | gateway route only (Phase 1b) | Gateway name, default `codewalia` |
| `CODEWALIA_HOME` | CLI, eval | Local data: ledger, eval results, stage cache, repo checkouts. Default `~/.codewalia` |
| `WALIA_LIVE` | tests | `1` allows tests tagged `live` |

Provider keys are read from the environment in exactly one module of `packages/models`. They are never logged, never written to a file, never put in an error message, never accepted as a command-line argument and never passed to a tool or a prompt. On the gateway route there are no provider keys in the environment at all.

## Changing a contract

A change to a type or a limit is one commit that edits this file and the code together and says why. Every package that imports the changed name is updated in the same pull request.
