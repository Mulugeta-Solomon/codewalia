// Checks that the root index.ts never exports one name twice once a
// folder exports a real `review` function. The contracts export only function types
// (ReviewFn and friends), so the implementation can take the plain name.
//
// Each case type-checks a temporary copy of packages/core/src with the real tsc binary.
// The copy lives in packages/core/.tmp/ (ignored by git), so `ai` and `zod` resolve by
// the normal upward node_modules lookup, wherever the OS temp directory is.
// The negative control proves the check can fail: two folders both exporting `review`
// must produce TS2308, and no other error.

import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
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
const TMP_ROOT = join(CORE_DIR, ".tmp");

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
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  try {
    rmdirSync(TMP_ROOT);
  } catch (error) {
    // Another run may still be using it, or it is already gone.
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "ENOTEMPTY" && code !== "ENOENT") throw error;
  }
});

function copyCore(): string {
  mkdirSync(TMP_ROOT, { recursive: true });
  const root = mkdtempSync(join(TMP_ROOT, "exports-"));
  tempDirs.push(root);
  cpSync(join(CORE_DIR, "src"), join(root, "src"), {
    recursive: true,
    filter: (source) => !source.endsWith(".test.ts"),
  });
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

      const codes = [...result.output.matchAll(/error (TS\d+)/g)].map((m) => m[1]);
      expect(result.status).not.toBe(0);
      expect(new Set(codes)).toEqual(new Set(["TS2308"]));
      expect(result.output).toMatch(/src\/index\.ts\(\d+,\d+\): error TS2308:.*'review'/);
    },
    TSC_TIMEOUT_MS,
  );
});
