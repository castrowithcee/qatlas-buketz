// Writes the OpenAPI document of the tree in the working directory to a file, without a server.
// Usage: node scripts/openapi.mjs <out.json>
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { build } from "esbuild";

const out = resolve(process.argv[2] ?? "openapi.json");
const work = mkdtempSync(join(tmpdir(), "openapi-"));
try {
  const bundle = join(work, "openapi.cjs");
  await build({
    stdin: {
      contents: `import { buildOpenApiDocument } from "./src/lib/api/openapi";
process.stdout.write(JSON.stringify(buildOpenApiDocument(), null, 2), () => process.exit(0));`,
      resolveDir: process.cwd(),
      loader: "ts",
    },
    absWorkingDir: process.cwd(),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "cjs",
    external: ["pg-native"],
    outfile: bundle,
    logLevel: "warning",
  });
  writeFileSync(
    out,
    execFileSync(process.execPath, [bundle], { maxBuffer: 64 * 1024 * 1024 }),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
