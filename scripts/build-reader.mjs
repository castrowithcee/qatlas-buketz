// Bundles the reader service. A script instead of a command line, because the tests build it too.
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

export function buildReader(outfile) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  return build({
    absWorkingDir: root,
    entryPoints: ["src/reader/index.ts"],
    outfile,
    bundle: true,
    platform: "node",
    target: "node22",
    // ESM, because pdfjs relies on import.meta.url; the banner serves the CommonJS dependencies.
    format: "esm",
    banner: {
      js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);',
    },
    logLevel: "warning",
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildReader("dist/reader.mjs");
}
