import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { SecondsPerFile, SplitByDuration } from "./tests/integration-split";

// Integration tests run against a running compose stack.
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    include: ["tests/integration/**/*.test.ts"],
    setupFiles: ["./tests/integration/setup.ts"],
    testTimeout: 120_000,
    hookTimeout: 120_000,
    fileParallelism: false,
    sequence: { sequencer: SplitByDuration },
    reporters: [
      "default",
      ...(process.env.GITHUB_ACTIONS ? ["github-actions"] : []),
      new SecondsPerFile(),
    ],
    // The tests call docker compose, which reads only .env on its own.
    env: {
      COMPOSE_ENV_FILES: process.env.COMPOSE_ENV_FILES ?? ".env,secrets.env",
    },
  },
});
