// Limits and budget caps from the "Limits" and "Budgets" tables in docs/contracts.md.
// Nothing else hard-codes these numbers. Change the document and this file together;
// test/contracts-doc.test.ts fails if they drift.

import type { ReviewInput } from "./contracts.js";

type Depth = ReviewInput["depth"];

// ---------------------------------------------------------------------------
// Limits
// ---------------------------------------------------------------------------

export const FINDER_STEPS = { standard: 30, deep: 60 } as const satisfies Record<Depth, number>;
export const VERIFIER_STEPS = 10;
export const MAX_CANDIDATES_PER_FINDER_RUN = 15;
export const MAX_INLINE_COMMENTS_PER_REVIEW = 8;
export const DIFF_SPLIT_CHANGED_LINES = 400;

export const READ_FILE_MAX_LINES = 400;
export const SEARCH_MAX_MATCHES = 100;
export const FIND_SYMBOL_MAX_MATCHES = 50;
export const LIST_DIR_MAX_ENTRIES = 200;
export const GIT_LOG_MAX_COMMITS = 20;
export const GIT_SHOW_MAX_LINES = 400;

export const TOOL_EXEC_TIMEOUT_MS = 30_000;
export const CLONE_EXEC_TIMEOUT_MS = 120_000;

// "8 KiB" in docs/contracts.md: 8 * 1024 bytes.
export const RULES_MD_MAX_BYTES = 8 * 1024;

// ---------------------------------------------------------------------------
// Budgets, in US dollars
// ---------------------------------------------------------------------------

export const REVIEW_CAP_USD = { standard: 1.0, deep: 3.0 } as const satisfies Record<Depth, number>;

export const SMOKE_EVAL_RUN_CAP_USD = 5; // smoke set, 10 PRs
export const FULL_EVAL_RUN_CAP_USD = 25; // Martian, 50 PRs

// PROPOSED, NOT IN FORCE: ReviewBench test run, 25 PRs. Waits on the maintainer's
// confirmation (docs/contracts.md, "Budgets"). Do not enforce or rely on it until then.
export const REVIEWBENCH_TEST_RUN_CAP_USD = 12.5;

export const MONTHLY_CAP_USD = 100; // everything, per calendar month
export const MONTHLY_ALERT_USD = 80;
