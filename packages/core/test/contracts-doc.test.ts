// contracts.ts and limits.ts mirror docs/contracts.md. These tests fail when the two
// drift apart: a type added to one and not the other, a declaration whose text differs
// once formatting is set aside, or a number changed in one place only.

import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import * as limits from "../src/limits.js";

const CORE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DOC = readFileSync(join(CORE_DIR, "..", "..", "docs", "contracts.md"), "utf8");
const CONTRACTS_TS = readFileSync(join(CORE_DIR, "src", "contracts.ts"), "utf8");

// Defined in docs/spec.md ("Eval harness"), with fields added in prose in contracts.md.
// The document has no code block for it, so only its name is checked here.
const FROM_SPEC = ["EvalCase"];

function exportedTypeNames(source: string): string[] {
  const names = [...source.matchAll(/^export (?:type|interface) (\w+)/gm)].map((m) => m[1]);
  return names.filter((name): name is string => name !== undefined).sort();
}

function tsBlocks(markdown: string): string {
  return [...markdown.matchAll(/```ts\n([\s\S]*?)```/g)].map((m) => m[1]).join("\n");
}

// Splits TypeScript source into its exported type and interface declarations, by name.
// Each runs from its `export` to the next top-level `export` or `import`.
function declarations(source: string): Map<string, string> {
  const code = source.replace(/\/\/[^\n]*|\/\*[\s\S]*?\*\//g, "");
  const starts = [...code.matchAll(/^(?:export|import) /gm)].map((m) => m.index);
  const found = new Map<string, string>();
  starts.forEach((start, i) => {
    const text = code.slice(start, starts[i + 1] ?? code.length);
    const name = /^export (?:type|interface) (\w+)/.exec(text)?.[1];
    if (name !== undefined) found.set(name, text);
  });
  return found;
}

// Sets aside what a formatter changes: comments (already removed), whitespace and line
// breaks, `;` and `,` between members or parameters, and a leading `|` in a union.
// What is left is one token per space, so a failure shows the declaration readably.
function normalise(declaration: string): string {
  const tokens = declaration.match(/"[^"]*"|=>|[\w$]+|\S/g) ?? [];
  const kept: string[] = [];
  for (const token of tokens) {
    if (token === ";" || token === ",") continue;
    if (token === "|" && ["=", "(", "<", ":", "["].includes(kept.at(-1) ?? "")) continue;
    kept.push(token);
  }
  return kept.join(" ");
}

function tableRows(markdown: string, heading: string): Map<string, number[]> {
  const section = markdown.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0];
  if (section === undefined) throw new Error(`no "## ${heading}" section in contracts.md`);
  const rows = new Map<string, number[]>();
  for (const line of section.split("\n")) {
    const cells = line.split("|").map((cell) => cell.trim());
    const [, label, value] = cells;
    if (label === undefined || value === undefined || cells.length !== 4) continue;
    if (label === "Constant" || label === "Scope" || label.startsWith("---")) continue;
    rows.set(
      label,
      [...value.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0])),
    );
  }
  return rows;
}

const SECONDS = 1000;
const KIB = 1024;

// Each table row's label, and the constants it is written as, in the row's own units.
const LIMIT_ROWS: Record<string, number[]> = {
  "Finder steps, standard / deep": [limits.FINDER_STEPS.standard, limits.FINDER_STEPS.deep],
  "Verifier steps": [limits.VERIFIER_STEPS],
  "Candidates per finder run": [limits.MAX_CANDIDATES_PER_FINDER_RUN],
  "Inline comments per review": [limits.MAX_INLINE_COMMENTS_PER_REVIEW],
  "Changed lines before a diff is split": [limits.DIFF_SPLIT_CHANGED_LINES],
  "`read_file` lines per call": [limits.READ_FILE_MAX_LINES],
  "`search` matches": [limits.SEARCH_MAX_MATCHES],
  "`find_symbol` matches": [limits.FIND_SYMBOL_MAX_MATCHES],
  "`list_dir` entries": [limits.LIST_DIR_MAX_ENTRIES],
  "`git_log` commits": [limits.GIT_LOG_MAX_COMMITS],
  "`git_show` lines": [limits.GIT_SHOW_MAX_LINES],
  "Tool `exec` timeout": [limits.TOOL_EXEC_TIMEOUT_MS / SECONDS],
  "Clone `exec` timeout": [limits.CLONE_EXEC_TIMEOUT_MS / SECONDS],
  "`rules.md` size": [limits.RULES_MD_MAX_BYTES / KIB],
};

const BUDGET_ROWS: Record<string, number[]> = {
  "Standard review": [limits.REVIEW_CAP_USD.standard],
  "Deep review": [limits.REVIEW_CAP_USD.deep],
  "Smoke eval run (10 PRs)": [limits.SMOKE_EVAL_RUN_CAP_USD],
  "Full eval run (Martian, 50 PRs)": [limits.FULL_EVAL_RUN_CAP_USD],
  "ReviewBench test run (25 PRs)": [limits.REVIEWBENCH_TEST_RUN_CAP_USD],
  "Month, everything": [limits.MONTHLY_CAP_USD, limits.MONTHLY_ALERT_USD],
};

describe("contracts.ts against docs/contracts.md", () => {
  it("exports exactly the types the document defines, plus EvalCase from the spec", () => {
    const documented = exportedTypeNames(tsBlocks(DOC));
    expect(documented.length).toBeGreaterThan(30);
    expect(exportedTypeNames(CONTRACTS_TS)).toEqual([...documented, ...FROM_SPEC].sort());
  });

  it("declares each documented type with the same text, formatting aside", () => {
    const documented = declarations(tsBlocks(DOC));
    const coded = declarations(CONTRACTS_TS);
    expect(documented.size).toBeGreaterThan(30);
    for (const [name, inDocument] of documented) {
      const inCode = coded.get(name);
      // Received is contracts.ts, expected is the document.
      expect({ name, text: inCode && normalise(inCode) }).toEqual({
        name,
        text: normalise(inDocument),
      });
    }
  });

  it("declares no functions and no values", () => {
    expect(CONTRACTS_TS).not.toMatch(
      /^export (?:declare |async )?(?:function|const|let|var|class|enum)\b/m,
    );
  });
});

describe("limits.ts against docs/contracts.md", () => {
  it.each([
    ["Limits", LIMIT_ROWS],
    ["Budgets", BUDGET_ROWS],
  ])("matches every row of the %s table", (heading, expected) => {
    const rows = tableRows(DOC, heading);
    expect([...rows.keys()].sort()).toEqual(Object.keys(expected).sort());
    for (const [label, numbers] of rows) {
      expect({ label, numbers }).toEqual({ label, numbers: expected[label] });
    }
  });
});
