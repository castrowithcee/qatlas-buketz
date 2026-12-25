import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { fetchChecked } from "../scripts/fetch-checked.mjs";

const ADDRESS = "https://example.org/license.txt";
const right = "The license";
const sha256 = createHash("sha256").update(right).digest("hex");

/** Each answer once, the last one for good. */
async function run(answers: (() => Response)[]) {
  const waits: number[] = [];
  let asked = 0;
  const result = await fetchChecked(sha256, ADDRESS, {
    get: async () => answers[Math.min(asked++, answers.length - 1)]!(),
    wait: async (ms) => waits.push(ms),
    report: () => {},
  }).then(String, (error: Error) => error);
  return { result, asked, waits };
}
const wrong = () => new Response("Something else");

describe("a download with a known checksum", () => {
  it("is asked for again after wrong content, an error and no answer", async () => {
    const { result, asked, waits } = await run([
      wrong,
      () => new Response(right, { status: 503 }),
      () => {
        throw new TypeError("fetch failed");
      },
      () => new Response(right),
    ]);
    expect(result).toBe(right);
    expect(asked).toBe(4);
    expect(waits).toEqual([...waits].sort((a, b) => a - b));
    expect(new Set(waits).size).toBe(3);
  });

  it("fails when the content stays wrong", async () => {
    const { result, asked } = await run([wrong]);
    expect(result).toBeInstanceOf(Error);
    expect(asked).toBe(6);
  });
});
