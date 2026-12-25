import { readAuthEnv } from "@/lib/auth/config";
import { isInstanceDomain, normalizeDomainName } from "./domain-name";
import { readPublic } from "./public-access";

/**
 * The link of the public teamspace that a domain serves right now, null for every other name. The
 * link is a secret, as everywhere. host is a name without a port. Throws like readPublic.
 */
export async function getDomainLink(host: string): Promise<string | null> {
  const hostname = normalizeDomainName(host);
  if (!hostname || isInstanceDomain(hostname, readAuthEnv().publicUrl)) {
    return null;
  }
  const { rows } = await readPublic((client) =>
    client.query<{ link: string | null }>(
      "SELECT app.read_public_domain($1) AS link",
      [hostname],
    ),
  );
  return rows[0]!.link;
}
