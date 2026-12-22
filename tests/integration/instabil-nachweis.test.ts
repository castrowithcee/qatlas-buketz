import { existsSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

// Temporary evidence, never merged: fails in every second run.
it("fails in every second run", () => {
  const marker = join(tmpdir(), "instabil-nachweis-integration");
  const second = existsSync(marker);
  if (second) rmSync(marker);
  else writeFileSync(marker, "");
  expect(second).toBe(false);
});
