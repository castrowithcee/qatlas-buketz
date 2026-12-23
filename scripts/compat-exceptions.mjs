// Reads and checks tests/compat/exceptions.json, the accepted breaks of published interfaces.
// An entry is {operation, change, reason} for the API or {sample, reason} for a file under tests/compat.
import { readFileSync } from "node:fs";

const SHAPES = [
  ["change", "operation", "reason"],
  ["reason", "sample"],
];

/** Throws with every problem. version is the one in package.json. */
export function parseExceptions(text, version) {
  const entries = JSON.parse(text);
  if (!Array.isArray(entries)) throw new Error("Exceptions must be an array.");
  if (entries.length > 0 && !version.startsWith("0.")) {
    throw new Error(
      `Version ${version}: from v1 on there are no exceptions, the change has to stay compatible.`,
    );
  }
  const problems = entries.flatMap((entry, index) => {
    const keys = Object.keys(entry ?? {}).sort();
    const known = SHAPES.some((shape) => String(shape) === String(keys));
    const filled = keys.every(
      (key) => typeof entry[key] === "string" && entry[key].trim() !== "",
    );
    return known && filled
      ? []
      : [
          `Exception ${index}: needs {operation, change, reason} or {sample, reason}, all filled.`,
        ];
  });
  if (problems.length > 0) throw new Error(problems.join("\n"));
  return {
    api: entries.filter((entry) => "change" in entry),
    samples: entries.filter((entry) => "sample" in entry),
  };
}

/** root: the repository. */
export function readExceptions(root) {
  const read = (file) => readFileSync(`${root}/${file}`, "utf8");
  return parseExceptions(
    read("tests/compat/exceptions.json"),
    JSON.parse(read("package.json")).version,
  );
}
