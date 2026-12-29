import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicAddress } from "@/lib/webhooks/address";

/**
 * Whether an assistant in the cloud can get to this instance. Without asking anybody outside, so only what is certain
 * is "no"; a name that resolves to private addresses only from here is "doubtful", as some networks resolve their own
 * address differently inside.
 */
export type Reach =
  { status: "yes" } | { status: "doubtful" } | { status: "no"; reason: string };

const LOCAL_NAME = /(?:^|\.)(?:localhost|local|internal|lan|home\.arpa|test)$/;
const LOOKUP_MS = 1500;

const no = (reason: string): Reach => ({ status: "no", reason });
const PRIVATE =
  "Die Adresse dieser Instanz ist nur in deinem eigenen Netz erreichbar.";

type Lookup = (host: string) => Promise<{ address: string }[]>;

export async function reachOf(
  publicUrl: URL,
  resolve: Lookup = (host) => lookup(host, { all: true }),
): Promise<Reach> {
  if (publicUrl.protocol !== "https:") {
    return no("Die Instanz läuft ohne HTTPS.");
  }
  if (publicUrl.port !== "" && publicUrl.port !== "443") {
    return no(
      `Die Instanz läuft auf Port ${publicUrl.port}. Erreichbar sein muss sie auf Port 443.`,
    );
  }
  const host = publicUrl.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (isIP(host))
    return isPublicAddress(host) ? { status: "yes" } : no(PRIVATE);
  if (!host.includes(".") || LOCAL_NAME.test(host)) return no(PRIVATE);
  let timer: NodeJS.Timeout | undefined;
  const addresses = await Promise.race([
    resolve(host).catch(() => []),
    new Promise<[]>((done) => {
      timer = setTimeout(() => done([]), LOOKUP_MS);
    }),
  ]);
  clearTimeout(timer);
  return addresses.length > 0 &&
    !addresses.some(({ address }) => isPublicAddress(address))
    ? { status: "doubtful" }
    : { status: "yes" };
}
