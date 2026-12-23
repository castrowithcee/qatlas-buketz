import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { baseUrl } from "./tests/integration/stack";

// Without them headless Chromium renders with SwiftShader on the CPU.
const gpuArgs =
  !process.env.CI && existsSync("/dev/nvidia0")
    ? [
        "--use-angle=gl-egl",
        "--ignore-gpu-blocklist",
        "--enable-gpu-rasterization",
      ]
    : [];

// Browser tests of the core flows, against a running compose stack (settings as in
// tests/integration/stack.ts).
export default defineConfig({
  testDir: "tests/browser",
  testMatch: "**/*.spec.ts",
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 90_000,
  expect: { timeout: 20_000 },
  reporter: process.env.CI ? [["list"], ["github"]] : "list",
  use: {
    baseURL: baseUrl,
    // A trace holds the session cookie: local only, and only of a failure.
    trace: process.env.CI ? "off" : "retain-on-failure",
  },
  projects: [
    {
      name: "chromium",
      use: {
        ...devices["Desktop Chrome"],
        launchOptions: { args: gpuArgs },
      },
    },
    { name: "webkit", use: { ...devices["Desktop Safari"] } },
  ],
});
