// Checks that the root index.ts never exports one name twice once a
// folder exports a real `review` function. The contracts export only function types
// (ReviewFn and friends), so the implementation can take the plain name.
//
// Each case type-checks a temporary copy of packages/core/src with the real tsc binary.
// The negative control proves the check can fail: two folders both exporting `review`
// must produce TS2308.

import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";

const CORE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TSC_BIN = join(
  dirname(createRequire(import.meta.url).resolve("typescript/package.json")),
  "bin",
  "tsc",
);
const TSC_TIMEOUT_MS = 60_000;

const REVIEW_IMPL = [
  'import type { ReviewFn } from "../contracts.js";',
  "",
  "export const review: ReviewFn = async () => {",
  '  throw new Error("not built");',
  "};",
  "",
].join("\n");

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    // The node_modules junction is removed as a link; its target is not touched.
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function copyCore(): string {
  const root = mkdtempSync(join(tmpdir(), "codewalia-core-exports-"));
  tempDirs.push(root);
  cpSync(join(CORE_DIR, "src"), join(root, "src"), {
    recursive: true,
    filter: (source) => !source.endsWith(".test.ts"),
  });
  // Lets the copy resolve `ai` and `zod` exactly as packages/core does.
  symlinkSync(join(CORE_DIR, "node_modules"), join(root, "node_modules"), "junction");
  const tsconfig = {
    extends: join(CORE_DIR, "tsconfig.json").replaceAll("\\", "/"),
    include: ["src"],
  };
  writeFileSync(join(root, "tsconfig.json"), `${JSON.stringify(tsconfig, null, 2)}\n`);
  // Without "type": "module" NodeNext reads the copy as CommonJS.
  writeFileSync(join(root, "package.json"), `${JSON.stringify({ type: "module" })}\n`);
  return root;
}

function addReviewTo(root: string, folder: string, fileName: string): void {
  writeFileSync(join(root, "src", folder, `${fileName}.ts`), REVIEW_IMPL);
  writeFileSync(join(root, "src", folder, "index.ts"), `export * from "./${fileName}.js";\n`);
}

function typecheck(root: string): { status: number | null; output: string } {
  const run = spawnSync(process.execPath, [TSC_BIN, "-p", root], {
    encoding: "utf8",
    timeout: TSC_TIMEOUT_MS,
  });
  if (run.error) throw run.error;
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

describe("packages/core root index.ts", () => {
  it(
    "type-checks with no duplicate export when a folder exports a function named review",
    () => {
      const root = copyCore();
      addReviewTo(root, "reviewer", "pipeline");
      // The name must reach the root unambiguously and match its contract type.
      writeFileSync(
        join(root, "src", "probe.ts"),
        [
          'import { review } from "./index.js";',
          'import type { ReviewFn } from "./index.js";',
          "",
          "export const probe: ReviewFn = review;",
          "",
        ].join("\n"),
      );

      const result = typecheck(root);

      expect(result.output).toBe("");
      expect(result.status).toBe(0);
    },
    TSC_TIMEOUT_MS,
  );

  it(
    "fails with TS2308 when two folders export review (negative control)",
    () => {
      const root = copyCore();
      addReviewTo(root, "reviewer", "pipeline");
      addReviewTo(root, "diff", "clash");

      const result = typecheck(root);

      expect(result.status).not.toBe(0);
      expect(result.output).toMatch(/src\/index\.ts\(\d+,\d+\): error TS2308:.*'review'/);
    },
    TSC_TIMEOUT_MS,
  );
});
