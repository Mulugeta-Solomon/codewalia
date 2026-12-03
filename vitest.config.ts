import { defineConfig } from "vitest/config";

// CI runs `pnpm -r test`, one package at a time with each package's own config.
// This root config is for running every package in one process locally.
export default defineConfig({
  test: {
    projects: ["packages/*", "apps/*"],
  },
});
