import { defineConfig } from "vitest/config";

// Shared by every package's vitest.config.ts. Merged, not inherited: Vitest projects
// referenced by directory do not inherit from the root config.
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts", "test/**/*.test.ts"],
    environment: "node",
    restoreMocks: true,
  },
});
