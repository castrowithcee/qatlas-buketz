import { statSync } from "node:fs";
import { basename } from "node:path";
import {
  BaseSequencer,
  type Reporter,
  type TestModule,
  type TestSpecification,
} from "vitest/node";
import measured from "./integration-seconds.json" with { type: "json" };

/**
 * Splits the integration tests into parts that take about as long as each other. Every part works the split out for
 * itself, so it must only depend on what is in the repository.
 */

export type TestFile = { name: string; bytes: number };

/** The files of each part. One without a measurement counts by its size. */
export function split(
  files: TestFile[],
  parts: number,
  seconds: Record<string, number> = measured,
): string[][] {
  const known = files.filter(({ name }) => name in seconds);
  const sum = (values: number[]) => values.reduce((all, it) => all + it, 0);
  const perByte =
    sum(known.map(({ name }) => seconds[name]!)) /
      sum(known.map(({ bytes }) => bytes)) || 1;
  const weighed = files
    .map(({ name, bytes }) => ({
      name,
      weight: seconds[name] ?? bytes * perByte,
    }))
    .sort((a, b) => b.weight - a.weight || (a.name < b.name ? -1 : 1));
  const result = Array.from({ length: parts }, () => ({
    names: [] as string[],
    weight: 0,
  }));
  // The longest first, each to the part that has the least so far.
  for (const { name, weight } of weighed) {
    const part = result.reduce((a, b) => (b.weight < a.weight ? b : a));
    part.names.push(name);
    part.weight += weight;
  }
  return result.map(({ names }) => names);
}

export class SplitByDuration extends BaseSequencer {
  override async shard(files: TestSpecification[]) {
    const { index, count } = this.ctx.config.shard!;
    const names = new Set(
      split(
        files.map(({ moduleId }) => ({
          name: basename(moduleId),
          bytes: statSync(moduleId).size,
        })),
        count,
      )[index - 1],
    );
    return files.filter(({ moduleId }) => names.has(basename(moduleId)));
  }
}

/** Ends the log with what integration-seconds.json holds, to be taken over from there. */
export class SecondsPerFile implements Reporter {
  onTestRunEnd(modules: readonly TestModule[]) {
    const seconds = modules.map((it) => [
      basename(it.moduleId),
      Math.round(it.diagnostic().duration / 1000),
    ]);
    console.log(
      `Seconds per file: ${JSON.stringify(Object.fromEntries(seconds))}`,
    );
  }
}
