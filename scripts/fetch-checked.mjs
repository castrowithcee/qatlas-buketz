// Downloads a file with a known checksum. A disturbed delivery can also hand over wrong content, so
// what does not match is asked for again.
// Usage: node fetch-checked.mjs <sha256> <url> <target>
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

/** Before each further attempt. */
const WAITS = [2_000, 4_000, 8_000, 16_000, 32_000];

/** Throws unless one of the attempts brings exactly this content. */
export async function fetchChecked(
  sha256,
  url,
  { get = fetch, wait = sleep, report = console.error } = {},
) {
  for (let attempt = 0; ; attempt++) {
    let problem;
    try {
      const response = await get(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) throw new Error(`status ${response.status}`);
      const content = Buffer.from(await response.arrayBuffer());
      const found = createHash("sha256").update(content).digest("hex");
      if (found === sha256) return content;
      problem = `sha256 is ${found}, expected ${sha256}`;
    } catch (error) {
      problem = error.message;
    }
    report(`${url}, attempt ${attempt + 1}: ${problem}`);
    if (attempt === WAITS.length) {
      throw new Error(`${url} did not arrive as expected.`);
    }
    await wait(WAITS[attempt]);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [sha256, url, target] = process.argv.slice(2);
  writeFileSync(target, await fetchChecked(sha256, url));
}
