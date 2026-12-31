import { lookup, Resolver } from "node:dns/promises";

/** The label in front of the domain that carries the TXT record. */
export const PROOF_LABEL = "_qatlas-one";
/** Of domains that were proven under the former name, see src/lib/former-name.ts. */
const FORMER_PROOF_LABEL = "_buketz";

const TRY_MS = 3_000;
const DEADLINE_MS = 8_000;

/** unknown: the name server gave no answer, which proves nothing either way. */
export type ProofResult = "found" | "absent" | "unknown";

/** Only of the tests: host:port of a name server of their own. */
async function testServer(value: string): Promise<string> {
  const [host, port = "53"] = value.split(":");
  const { address } = await lookup(host!, { family: 4 });
  return `${address}:${port}`;
}

/** Whether the TXT record of the domain holds the value. The answer is not trusted in any other way. */
export async function lookupProof(
  hostname: string,
  proof: string,
  env: Record<string, string | undefined> = process.env,
): Promise<ProofResult> {
  const resolver = new Resolver({ timeout: TRY_MS, tries: 2 });
  const deadline = setTimeout(() => resolver.cancel(), DEADLINE_MS);
  try {
    if (env.DOMAIN_TEST_DNS) {
      resolver.setServers([await testServer(env.DOMAIN_TEST_DNS)]);
    }
    const holds = async (label: string): Promise<ProofResult> => {
      try {
        const records = await resolver.resolveTxt(`${label}.${hostname}`);
        // A long value comes in parts.
        return records.some((parts) => parts.join("") === proof)
          ? "found"
          : "absent";
      } catch (error) {
        const { code } = error as { code?: string };
        return code === "ENOTFOUND" || code === "ENODATA"
          ? "absent"
          : "unknown";
      }
    };
    const found = await holds(PROOF_LABEL);
    if (found === "found") return found;
    const before = await holds(FORMER_PROOF_LABEL);
    return before === "absent" ? found : before;
  } catch {
    return "unknown";
  } finally {
    clearTimeout(deadline);
  }
}
