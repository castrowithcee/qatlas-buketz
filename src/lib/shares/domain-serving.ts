import { readAuthEnv } from "@/lib/auth/config";
import { isInstanceDomain, normalizeDomainName } from "./domain-name";
import { readPublic } from "./public-access";

/** A name that was confirmed as the domain of a teamspace once, with its link while it is served. */
export type ServedDomain = { name: string; link: string | null };

/** Null for a name that never was such a domain. Throws like readPublic. */
export async function findDomain(name: string): Promise<ServedDomain | null> {
  const { rows } = await readPublic((client) =>
    client.query<{ known: boolean; link: string | null }>(
      "SELECT app.is_public_domain_name($1) AS known, app.read_public_domain($1) AS link",
      [name],
    ),
  );
  const { known, link } = rows[0]!;
  return known ? { name, link } : null;
}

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
