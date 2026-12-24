// Writes src/lib/symbols/symbols.svg, the shapes of the names in library.json, from an unpacked
// npm package lucide-static. A new version also belongs into scripts/licenses/overrides.json.
// Usage: node scripts/symbols.mjs <package directory>
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const from = process.argv[2];
if (!from) throw new Error("Usage: node scripts/symbols.mjs <directory>");
const at = (path) => fileURLToPath(new URL(path, import.meta.url));

const { version } = JSON.parse(
  readFileSync(join(from, "package.json"), "utf8"),
);
const library = JSON.parse(
  readFileSync(at("../src/lib/symbols/library.json"), "utf8"),
);
const shapes = library
  .flatMap(({ symbols }) => symbols.map(([name]) => name))
  .sort()
  .map((name) => {
    const svg = readFileSync(join(from, "icons", `${name}.svg`), "utf8");
    const shape = /<svg[^>]*>([^]*)<\/svg>/.exec(svg)?.[1];
    if (!shape) throw new Error(`${name} has no shape`);
    const line = shape.trim().replace(/\s*\n\s*/g, "");
    return `<symbol id="${name}" viewBox="0 0 24 24">${line}</symbol>`;
  });
writeFileSync(
  at("../src/lib/symbols/symbols.svg"),
  // The build reads the size of an image it serves.
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><!-- Lucide ${version}, see scripts/licenses/packages/lucide.txt -->\n${shapes.join("\n")}\n</svg>\n`,
);
console.log(`${shapes.length} symbols of Lucide ${version}`);
