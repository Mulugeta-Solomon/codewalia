// Shared types for every package. Mirrors docs/contracts.md; change both together,
// test/contracts-doc.test.ts fails if they drift. Types only: no logic, no declared functions.

import type { LanguageModel } from "ai";

// ---------------------------------------------------------------------------
// Core types, from the spec
// ---------------------------------------------------------------------------

export type Severity = "low" | "medium" | "high" | "critical";
export type Category =
  | "bug"
  | "security"
  | "concurrency"
  | "data"
  | "api"
  | "perf"
  | "test_gap"
  | "doc_defect"
  | "style";
export type Verdict = "confirmed" | "refuted" | "unsure";

export interface Evidence {
  file: string; // repo-relative, forward slashes
  startLine: number; // 1-based, inclusive, head version
  endLine: number;
  excerpt: string; // the lines quoted, or command output
}

export interface Finding {
  id: string; // random, set by code; see "Finding id and fingerprint"
  fingerprint: string; // set by code; see "Finding id and fingerprint"
  file: string;
  startLine: number;
  endLine: number;
  inDiff: boolean; // set by code from the diff; false: goes in the summary, not inline
  severity: Severity;
  category: Category;
  title: string; // one line
  claim: string; // what is wrong and why it matters
  evidence: Evidence[]; // at least one, or the finding is rejected
  suggestion?: string;
  confidence: number; // 0 to 1
  source: "finder" | "static";
  verdict?: Verdict;
  verifierNote?: string;
}

export interface Workspace {
  exec(
    argv: string[],
    opts?: { cwd?: string; timeoutMs?: number },
  ): Promise<{ stdout: string; stderr: string; exitCode: number }>;
  readFile(path: string): Promise<string>;
}

export interface ReviewInput {
  repo: string;
  baseSha: string;
  headSha: string;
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
  verify(
    candidate: Finding,
    input: ReviewInput,
    ws: Workspace,
    budget: Budget,
  ): Promise<{ verdict: Verdict; note: string }>;
}

// ---------------------------------------------------------------------------
// Not defined in the spec, which names them; defined in docs/contracts.md
// ---------------------------------------------------------------------------

export interface DiffHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  header: string; // text after the second @@
  lines: string[]; // each keeps its leading "+", "-" or " "
}

export interface DiffFile {
  path: string; // new path, repo-relative, forward slashes
  oldPath?: string; // set for renames
  status: "added" | "modified" | "deleted" | "renamed";
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: DiffHunk[]; // empty for binary files
}

export type ModelRole = "finder" | "verifier" | "judge"; // a later phase may add roles

// Which vendor finds and which verifies. The two "-only" pairings put both on one
// vendor; they are a control for the eval harness and are refused everywhere else.
export type Pairing = "claude-finds" | "gpt-finds" | "claude-only" | "gpt-only";

export interface ModelCall {
  role: ModelRole;
  model: string; // the model ID sent to the gateway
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

export interface ModelSet {
  finder: LanguageModel;
  verifier: LanguageModel;
  judge?: LanguageModel; // eval only
  pairing: Pairing;
  ids: { finder: string; verifier: string; judge?: string }; // for the ledger and reports
}

export interface Pricer {
  costUsd(
    model: string,
    usage: { inputTokens: number; cachedTokens: number; outputTokens: number },
  ): number;
}

// Turns what the AI SDK reports for one call into the three counts the ledger prices.
// Implemented in packages/models, because the details differ per vendor.
export interface UsageReader {
  read(
    role: ModelRole,
    usage: unknown,
    providerMetadata: unknown,
  ): { inputTokens: number; cachedTokens: number; outputTokens: number };
}

// Switches for the mechanisms the harness measures. Later phases add fields.
// Both apply in settle() only, so changing one never invalidates the stage cache.
export interface Flags {
  verifier: boolean; // false: finder-only baseline
  evidenceCheck: boolean; // false: skip the mechanical check
}

export interface RepoConfig {
  version: 1;
  review: {
    onOpen: boolean;
    onPush: boolean;
    depth: "standard" | "deep";
    maxComments: number;
    minSeverity: Severity;
  };
  ignore: string[];
  categories: Partial<Record<Category, "off" | "summary" | "inline">>;
  verify: { execute: boolean };
  budget: { perReviewUsd: number };
}

export interface ReviewResult {
  candidates: Finding[]; // everything found, with verdicts where verified
  posted: Finding[]; // would be inline comments, after rank
  summaryOnly: Finding[]; // confirmed but outside the diff, under min severity, or category "summary"
  cutShort: boolean; // the budget stopped the finder
  costUsd: number;
  ms: number;
}

// ---------------------------------------------------------------------------
// The entry point, in two halves. Function types, not declared functions: the
// packages that implement them export `createReviewer`, `findCandidates`,
// `settle` and `review` and check each against its type, so the root index.ts
// never exports one name twice.
// ---------------------------------------------------------------------------

export type CreateReviewerFn = (deps: {
  models: ModelSet;
  pricer: Pricer;
  usage: UsageReader;
  config: RepoConfig;
}) => Reviewer;

// A reviewer plus everything about its first half that the stage cache must hash.
export interface ReviewerBundle {
  reviewer: Reviewer;
  findConfig: Record<string, string | number>; // model ID, prompt text, tool names, limits
}

export interface ReviewDeps {
  reviewer: Reviewer;
  budget: Budget;
  config: RepoConfig;
  flags: Flags;
}

// First half: split the diff if large, run find on each group, merge the candidates.
export interface FindOutcome {
  candidates: Finding[]; // no verdicts yet
  cutShort: boolean;
  costUsd: number;
  ms: number;
}
export type FindCandidatesFn = (
  input: ReviewInput,
  ws: Workspace,
  deps: ReviewDeps,
) => Promise<FindOutcome>;

// Second half: evidence check -> verify each candidate -> rank. It never changes its input.
export type SettleFn = (
  found: FindOutcome,
  input: ReviewInput,
  ws: Workspace,
  deps: ReviewDeps,
) => Promise<ReviewResult>;

// review = settle(await findCandidates(...), ...)
export type ReviewFn = (
  input: ReviewInput,
  ws: Workspace,
  deps: ReviewDeps,
) => Promise<ReviewResult>;

// ---------------------------------------------------------------------------
// Eval types
// ---------------------------------------------------------------------------

// From the spec's "Eval harness" section, with three fields added in docs/contracts.md:
// `dataset`, `intent` and `speculative`.
export interface EvalCase {
  id: string; // starts with the dataset name and a slash, e.g. "martian/..."
  dataset: "martian" | "reviewbench" | "own";
  repo: string; // owner/name
  prUrl: string;
  baseSha: string;
  headSha: string;
  language: string;
  intent?: { title: string; body: string }; // when the source data has the PR's title and description
  golden: {
    id: string;
    text: string; // the issue a good reviewer should raise
    severity: Severity;
    categories: Category[];
    file?: string;
    speculative?: boolean; // Martian's "speculative" tag; not one of our categories
  }[]; // empty for a clean PR
}

export interface CaseResult {
  caseId: string;
  result?: ReviewResult;
  findFromCache: boolean; // the first half was replayed from the stage cache
  error?: string; // the case failed to run; it is reported, not scored as zero findings
}

export interface Score {
  profile: "all" | "core"; // core excludes style and Martian's "speculative" tag
  posted: number;
  golden: number;
  matched: number;
  precision: number;
  recall: number;
  f1: number;
  adjudicated?: {
    // present once unmatched findings have been labelled
    labelled: number;
    valid: number;
    unlabelled: number;
    precision: number; // (matched + valid) / posted
  };
  recallBySeverity: Record<Severity, number>;
  commentsPerPr: number;
  costPerPrUsd: number;
  latencyMsP50: number;
  latencyMsP95: number;
}

export interface EvalRun {
  id: string;
  dataset: string;
  configName: string;
  configHash: string;
  findHash: string; // the part of the config that decides the first half
  repeat: number; // 0 for a single run; repeats never share a stage-cache entry
  settleRepeat: number; // 0 normally; above 0 when the same candidates are settled again
  startedAt: string;
  partial: boolean;
  costUsd: number;
  scores: Score[];
  cases: CaseResult[];
}

// What compareRuns returns for each metric.
export interface MetricDelta {
  metric: "precision" | "recall" | "f1";
  profile: "all" | "core";
  delta: number; // b minus a, on the cases both runs finished
  interval95: [number, number]; // paired bootstrap over cases
  runSpread?: number; // the spread that applies to this pair, when measured
  real: boolean; // interval excludes zero and |delta| exceeds runSpread
}
