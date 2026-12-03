import { describe, expect, it } from "vitest";
import * as entry from "./index.js";

describe("@codewalia/workspace-cf entry point", () => {
  it("loads as an ES module", () => {
    expect(entry).toBeTypeOf("object");
  });
});
