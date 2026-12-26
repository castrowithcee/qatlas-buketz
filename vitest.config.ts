import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    environment: "node",
    // Only stops a test that hangs: on a busy machine the default of 5 seconds stops working ones.
    testTimeout: 60_000,
    globalSetup: "./tests/build-page-converter.ts",
    include: ["src/**/*.test.{ts,tsx}", "tests/**/*.test.ts"],
    // The editor of boards is made for bundlers.
    server: { deps: { inline: [/@excalidraw/, /roughjs/] } },
    // Needs a running compose stack, see vitest.integration.config.ts.
    exclude: ["node_modules/**", "tests/integration/**"],
  },
});
