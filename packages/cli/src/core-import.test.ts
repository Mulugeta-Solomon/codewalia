// Checks that another package imports the contracts from
// @codewalia/core by name, with no build step. `pnpm -r typecheck` checks the types;
// Vitest checks the runtime import of a constant through the workspace link.

import type {
  Budget,
  Finding,
  FindOutcome,
  ReviewDeps,
  ReviewFn,
  Workspace,
} from "@codewalia/core";
import { MAX_INLINE_COMMENTS_PER_REVIEW, REVIEW_CAP_USD } from "@codewalia/core";
import { describe, expect, expectTypeOf, it } from "vitest";

describe("@codewalia/core from another package", () => {
  it("exposes the contract types", () => {
    expectTypeOf<Finding["evidence"]>().toBeArray();
    expectTypeOf<Workspace["readFile"]>().returns.resolves.toBeString();
    expectTypeOf<Budget["capUsd"]>().toBeNumber();
    expectTypeOf<ReviewDeps["budget"]>().toEqualTypeOf<Budget>();
    expectTypeOf<FindOutcome["cutShort"]>().toBeBoolean();
    expectTypeOf<Awaited<ReturnType<ReviewFn>>["posted"]>().toEqualTypeOf<Finding[]>();
  });

  it("exposes the limits at runtime", () => {
    expect(MAX_INLINE_COMMENTS_PER_REVIEW).toBe(8);
    expect(REVIEW_CAP_USD).toEqual({ standard: 1, deep: 3 });
  });
});
