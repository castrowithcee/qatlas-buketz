import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    globalSetup: "./tests/build-page-converter.ts",
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    // Needs a running compose stack, see vitest.integration.config.ts.
    exclude: ["node_modules/**", "tests/integration/**"],
  },
});
